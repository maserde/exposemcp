import assert from 'node:assert/strict';
import { appendFile, mkdtemp, open, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Mock } from 'node:test';
import { type TestContext, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { appendLogLine } from './daily-file.ts';
import { LogFollower, type LogFollowerConfig } from './follower.ts';
import type { LogFollowerEntry } from './follower-batch.ts';

interface FollowerFixture {
  dir: string;
  checkpointFile: string;
  messages: string[];
  stderr: Mock<typeof process.stderr.write>;
  config: LogFollowerConfig;
  start: (overrides?: Partial<LogFollowerConfig>) => LogFollower;
}

const beforeMidnight = '2026-12-25T23:59:59.999Z';
const midnight = '2026-12-26T00:00:00.000Z';
const firstFile = 'app-2026-12-25.log';

/** Builds a fixture in the same format as a real app log. */
function line(message: string, time: string = beforeMidnight): string {
  return JSON.stringify({ time, level: 'info', service: 'hub', event: 'fixture', message });
}

/** Gives each test its own directory and captures only follower diagnostics. */
async function fixture(t: TestContext): Promise<FollowerFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-follower-'));
  const messages: string[] = [];
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  const checkpointFile = join(dir, 'positions.json');
  const config: LogFollowerConfig = {
    dir,
    checkpointFile,
    types: ['app'],
    maxLines: 2,
    pollIntervalMs: 5,
    async send(entries: readonly LogFollowerEntry[]): Promise<void> {
      for (const { entry } of entries) {
        messages.push(String('message' in entry ? entry.message : 'unexpected input'));
      }
    },
  };
  const followers: LogFollower[] = [];
  t.after(async () => {
    await Promise.all(followers.map((follower) => follower.close()));
    await rm(dir, { recursive: true, force: true });
  });
  return {
    dir,
    checkpointFile,
    messages,
    stderr,
    config,
    start(overrides: Partial<LogFollowerConfig> = {}): LogFollower {
      const follower = new LogFollower({ ...config, ...overrides });
      followers.push(follower);
      follower.start();
      return follower;
    },
  };
}

/** Waits for one observable outcome, with a deadline shorter than the file test limit. */
async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = performance.now() + 3000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, 'Timed out waiting for delivered lines');
    await delay(5);
  }
}

test('checkpoints a successful in-flight send during close and resumes at its byte offset', {
  timeout: 4500,
}, async (t) => {
  const { start, dir, messages, checkpointFile } = await fixture(t);
  const first = line('first 🌙');
  appendLogLine(dir, 'app', beforeMidnight, first);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  t.signal.addEventListener('abort', () => finish.resolve(), { once: true });
  const follower = start({
    async send(): Promise<void> {
      messages.push('first 🌙');
      started.resolve();
      await finish.promise;
    },
  });
  follower.start();
  await started.promise;
  const closing = follower.close();
  finish.resolve();
  await closing;

  assert.deepEqual(JSON.parse(await readFile(checkpointFile, 'utf8')), {
    app: { [firstFile]: Buffer.byteLength(`${first}\n`) },
  });
  assert.equal((await stat(checkpointFile)).mode & 0o777, 0o600);
  appendLogLine(dir, 'app', beforeMidnight, line('second'));
  appendLogLine(dir, 'app', beforeMidnight, line('third'));
  const resumed = start();
  await waitFor(() => messages.length === 3);
  await resumed.close();
  assert.deepEqual(messages, ['first 🌙', 'second', 'third']);
});

test('waits for a partial UTF-8 line before crossing UTC midnight', { timeout: 4500 }, async (t) => {
  const { start, dir, messages } = await fixture(t);
  appendLogLine(dir, 'app', beforeMidnight, line('first'));
  const partial = Buffer.from(`${line('second 😀')}\n`);
  const split = partial.indexOf(Buffer.from('😀')) + 2;
  const path = join(dir, firstFile);
  await appendFile(path, partial.subarray(0, split));
  appendLogLine(dir, 'app', midnight, line('third', midnight));
  const follower = start();
  await waitFor(() => messages.length === 1);
  await delay(30);
  assert.deepEqual(messages, ['first']);
  await appendFile(path, partial.subarray(split));
  await waitFor(() => messages.length === 3);
  await follower.close();
  assert.deepEqual(messages, ['first', 'second 😀', 'third']);
});

test('skips a damaged line once and preserves an emoji across read chunks and batches', {
  timeout: 4500,
}, async (t) => {
  const { start, dir, messages, stderr, config } = await fixture(t);
  const head = line('').indexOf('"message":"') + '"message":"'.length;
  const message = `${'x'.repeat(16 * 1024 - head - 1)}😀`;
  const first = `${line(message)}\n`;
  await writeFile(join(dir, firstFile), `${first}{malformed}\n${line('last 🚀')}\n`);
  const batches: number[] = [];
  const follower = start({
    maxLines: 10,
    maxBytes: Buffer.byteLength(first) + 1,
    async send(entries: readonly LogFollowerEntry[]): Promise<void> {
      batches.push(entries.length);
      await config.send(entries);
    },
  });
  await waitFor(() => messages.length === 2);
  await follower.close();
  const resumed = start();
  await delay(20);
  await resumed.close();
  assert.deepEqual(batches, [1, 1]);
  assert.ok(messages[0] === message);
  assert.equal(messages[1], 'last 🚀');
  const warnings = stderr.mock.calls
    .map((call) => String(call.arguments[0]))
    .filter((text) => text.includes('log_lines_skipped'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? '', /"damaged":1/);
  assert.doesNotMatch(warnings[0] ?? '', /malformed}/);
});

test('continues when retention removes the last checkpointed file', { timeout: 4500 }, async (t) => {
  const { start, dir, messages } = await fixture(t);
  appendLogLine(dir, 'app', beforeMidnight, line('before cleanup'));
  const follower = start();
  await waitFor(() => messages.length === 1);
  await follower.close();
  await unlink(join(dir, firstFile));
  appendLogLine(dir, 'app', midnight, line('after cleanup', midnight));
  const resumed = start();
  await waitFor(() => messages.length === 2);
  await resumed.close();
  assert.deepEqual(messages, ['before cleanup', 'after cleanup']);
});

test('bounds the read buffer even while skipping one 50 MiB oversized line', { timeout: 4500 }, async (t) => {
  const { start, dir, messages, stderr } = await fixture(t);
  const path = join(dir, firstFile);
  appendLogLine(dir, 'app', beforeMidnight, line('before'));
  const file = await open(path, 'r+');
  try {
    await file.write(
      Buffer.from(`\n${line('after')}\n`),
      0,
      Buffer.byteLength(`\n${line('after')}\n`),
      50 * 1024 * 1024,
    );
  } finally {
    await file.close();
  }
  const follower = start({ maxBytes: 1024 });
  await waitFor(() => messages.length === 2);
  await follower.close();
  assert.deepEqual(messages, ['before', 'after']);
  const diagnostics = stderr.mock.calls.map((call) => String(call.arguments[0]));
  assert.equal(diagnostics.filter((text) => text.includes('log_line_oversized')).length, 1);
  assert.ok(diagnostics.every((text) => !text.includes('log_lines_skipped')));
});

test('revisits a previous-day file after midnight and restart without replaying its earlier lines', {
  timeout: 4500,
}, async (t) => {
  const { start, dir, messages } = await fixture(t);
  appendLogLine(dir, 'app', beforeMidnight, line('old'));
  appendLogLine(dir, 'app', midnight, line('new', midnight));
  const follower = start();
  await waitFor(() => messages.length === 2);
  await follower.close();

  appendLogLine(dir, 'app', beforeMidnight, line('late old'));
  const resumed = start();
  await waitFor(() => messages.length === 3);
  await resumed.close();
  assert.deepEqual(messages, ['old', 'new', 'late old']);
});

test('skips an oversized valid line once and resumes without replaying either neighbor', {
  timeout: 4500,
}, async (t) => {
  const { start, dir, messages, checkpointFile, stderr } = await fixture(t);
  const first = line('before 🌙');
  const hidden = 'oversized-fixture-text';
  const oversized = line(hidden.repeat(1000));
  const last = line('after');
  await writeFile(join(dir, firstFile), `${first}\n${oversized}\n${last}\n`);

  const follower = start({ maxBytes: 1024 });
  await waitFor(() => messages.includes('after'));
  await follower.close();
  assert.deepEqual(messages, ['before 🌙', 'after']);
  assert.deepEqual(JSON.parse(await readFile(checkpointFile, 'utf8')), {
    app: { [firstFile]: Buffer.byteLength(`${first}\n${oversized}\n${last}\n`) },
  });

  appendLogLine(dir, 'app', beforeMidnight, line('after restart'));
  const resumed = start({ maxBytes: 1024 });
  await waitFor(() => messages.includes('after restart'));
  await resumed.close();
  assert.deepEqual(messages, ['before 🌙', 'after', 'after restart']);

  const diagnostics = stderr.mock.calls.map((call) => String(call.arguments[0]));
  const warnings = diagnostics.filter((text) => text.includes('log_line_oversized'));
  assert.equal(warnings.length, 1);
  assert.partialDeepStrictEqual(JSON.parse(warnings[0]!), {
    event: 'log_line_oversized',
    file: firstFile,
    offset: Buffer.byteLength(`${first}\n`),
    sizeBytes: Buffer.byteLength(`${oversized}\n`),
  });
  assert.ok(diagnostics.every((text) => !text.includes(hidden) && !text.includes('log_lines_skipped')));
});
