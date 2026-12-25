import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { CallError } from '../call-error.ts';
import { createLogger } from './logger.ts';
import { findLogsByRequestId } from './reader.ts';

const beforeMidnight = '2026-12-25T23:59:59.999Z';
const midnight = '2026-12-26T00:00:00.000Z';

/** Creates a private test directory and removes it even when an assertion fails. */
async function logDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-logs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('rotates at UTC midnight and emits the same redacted JSON to stdout and disk', async (t) => {
  const dir = await logDir(t);
  const stdout = t.mock.method(process.stdout, 'write', () => true);
  let time = beforeMidnight;
  const logger = createLogger({ service: 'hub', dir, now: () => new Date(time) });
  const fields = {
    token: 'fixture-token',
    authorization: 'fixture-authorization',
    privateKey: 'fixture-private-key',
    password: 'fixture-password',
    secret: 'fixture-secret',
    apiKey: 'fixture-api-key',
  };
  logger.debug('not written at the default level');
  logger.info({ requestId: 'req-1', ...fields, details: { ...fields, safe: 'visible' } }, 'started');
  time = midnight;
  const cause: unknown = await readFile(join(dir, 'missing-file')).catch((error: unknown) => error);
  assert.ok(cause instanceof Error);
  const error = new CallError('internal_error', 'fixture failure', { cause });
  logger.child({ relayId: 'relay-1' }).error({ requestId: 'req-1', error }, 'failed');
  logger.error({ requestId: 'req-2', error: cause }, 'could not read file');

  const names = (await readdir(dir)).sort();
  assert.deepEqual(names, ['app-2026-12-25.log', 'app-2026-12-26.log']);
  for (const name of names) {
    assert.equal((await stat(join(dir, name))).mode & 0o777, 0o600);
  }
  const first = await readFile(join(dir, 'app-2026-12-25.log'), 'utf8');
  const second = await readFile(join(dir, 'app-2026-12-26.log'), 'utf8');
  assert.equal(stdout.mock.calls.map((call) => call.arguments[0]).join(''), first + second);
  for (const value of Object.values(fields)) {
    assert.ok(!(first + second).includes(value));
  }
  const redacted = Object.fromEntries(Object.keys(fields).map((key) => [key, '[Redacted]']));
  assert.deepEqual(JSON.parse(first), {
    time: beforeMidnight,
    level: 'info',
    service: 'hub',
    message: 'started',
    requestId: 'req-1',
    ...redacted,
    details: { ...redacted, safe: 'visible' },
  });
  const matches = await findLogsByRequestId(dir, 'req-1');
  assert.equal(matches.length, 2);
  const nodeError = { type: 'Error', message: cause.message, code: 'ENOENT', stack: cause.stack };
  assert.partialDeepStrictEqual(matches[1], {
    time: midnight,
    level: 'error',
    service: 'hub',
    message: 'failed',
    requestId: 'req-1',
    relayId: 'relay-1',
    error: {
      type: 'CallError',
      message: 'fixture failure',
      code: 'internal_error',
      stack: error.stack,
      cause: nodeError,
    },
  });
  const [nativeEntry] = await findLogsByRequestId(dir, 'req-2');
  assert.partialDeepStrictEqual(nativeEntry, { message: 'could not read file', error: nodeError });
});

test('reports a missing log directory on stderr and keeps logging to stdout', async (t) => {
  const dir = join(await logDir(t), 'missing');
  const stdout = t.mock.method(process.stdout, 'write', () => true);
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  const logger = createLogger({ service: 'relay', dir, level: 'debug', now: () => new Date(midnight) });

  assert.doesNotThrow(() => logger.debug({ requestId: 'req-1' }, 'stdout only'));
  assert.equal(stdout.mock.calls.length, 1);
  assert.match(String(stderr.mock.calls[0]?.arguments[0]), /log file.*ENOENT/i);
  assert.ok(!String(stderr.mock.calls[0]?.arguments[0]).includes('stdout only'));

  await mkdir(dir);
  logger.debug({ requestId: 'req-1' }, 'recovered');
  assert.equal(stderr.mock.calls.length, 1);
  assert.equal((await findLogsByRequestId(dir, 'req-1'))[0]?.message, 'recovered');
});

test('skips malformed entries and unrelated files and sorts matching entries by time', async (t) => {
  const dir = await logDir(t);
  const base = { time: midnight, level: 'info', service: 'relay', message: 'late', requestId: 'req-1' };
  const lateFile = join(dir, 'app-2026-12-26.log');
  await writeFile(lateFile, `${JSON.stringify(base)}\n{bad\nnull\n`);
  await appendFile(lateFile, `${JSON.stringify({ ...base, time: 'broken' })}\n`);
  await appendFile(lateFile, `${JSON.stringify({ ...base, time: '2026-12-26T00:00:00.1Z', message: 'later' })}\n`);
  await appendFile(lateFile, `${JSON.stringify({ ...base, time: '2026-12-26T00:00:00Z', message: 'same instant' })}\n`);
  await writeFile(
    join(dir, 'app-2026-12-25.log'),
    `${JSON.stringify({ ...base, time: beforeMidnight, message: 'early' })}\n`,
  );
  await writeFile(
    join(dir, 'audit-2026-12-26.log'),
    `${JSON.stringify({ ...base, time: '2026-12-26T00:00:00.200Z', message: 'audit' })}\n`,
  );
  await writeFile(
    join(dir, 'relay-2026-12-26.log'),
    `${JSON.stringify({ ...base, time: '2026-12-26T00:00:00.300Z', message: 'relay' })}\n`,
  );
  await writeFile(join(dir, 'audit-inputs-2026-12-26.log'), `${JSON.stringify(base)}\n`);
  await mkdir(join(dir, 'app-2026-12-27.log'));

  const entries = await findLogsByRequestId(dir, 'req-1');
  assert.deepEqual(
    entries.map((entry) => entry.message),
    ['early', 'late', 'same instant', 'later', 'audit', 'relay'],
  );
  assert.deepEqual(await findLogsByRequestId(dir, 'absent'), []);
});
