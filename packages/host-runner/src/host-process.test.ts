import assert from 'node:assert/strict';
import { closeSync, fstatSync, openSync } from 'node:fs';
import { constants } from 'node:os';
import { test } from 'node:test';
import { MAX_MESSAGE_BYTES } from '@mcp-platform/shared';
import { type ProcessListener, type ProcessSettings, runHostProcess } from './host-process.ts';

const term = 128 + constants.signals.SIGTERM;
const kill = 128 + constants.signals.SIGKILL;

/** Runs an inline Node program as the current user, without inheriting its environment. */
function settings(program: string): ProcessSettings {
  return {
    file: process.execPath,
    args: ['-e', program],
    env: {},
    cwd: process.cwd(),
    uid: process.getuid!(),
    gid: process.getgid!(),
  };
}

/** Provides callbacks for tests that only need to observe one of the streams. */
function listener(overrides: Partial<ProcessListener> = {}): ProcessListener {
  return { onStarted: () => {}, onOutput: () => {}, onLog: () => {}, ...overrides };
}

/** Asserts that a PID no longer exists. */
function assertGone(pid: number): void {
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
}

test('uses only the supplied environment and does not inherit open files', async () => {
  const fd = openSync(import.meta.filename, 'r');
  const { dev, ino } = fstatSync(fd);
  const key = 'HOST_RUNNER_TEST_PARENT_ONLY';
  const previous = process.env[key];
  process.env[key] = 'parent-only';
  const output: string[] = [];
  const errors: string[] = [];
  let write: ((line: string) => void) | undefined;
  const launch = settings(`
    const { fstatSync } = require('node:fs');
    const { once } = require('node:events');
    for (let fd = 3; fd <= ${Math.max(256, fd)}; fd++) {
      try {
        const stat = fstatSync(fd);
        if (stat.dev === ${dev} && stat.ino === ${ino}) {
          process.exit(9);
        }
      } catch (error) {
        if (error.code !== 'EBADF') {
          throw error;
        }
      }
    }
    console.log(JSON.stringify(process.env));
    console.error('stderr');
    once(process.stdin, 'data').then(([chunk]) => {
      console.log(chunk.toString().trimEnd());
      process.stdin.pause();
      process.exitCode = 7;
    });
  `);
  launch.env = { HOST_RUNNER_TEST_EXPLICIT: 'child-only' };
  try {
    const code = await runHostProcess(
      launch,
      listener({
        onStarted: (send) => {
          write = send;
          send('stdin');
        },
        onOutput: (line) => output.push(line),
        onLog: (line) => errors.push(line),
      }),
      new AbortController().signal,
    );
    assert.equal(code, 7);
    const childEnv: Record<string, string> = JSON.parse(output[0] ?? '{}');
    if (process.platform === 'darwin') {
      // macOS supplies this entry even when spawn passes a complete environment.
      delete childEnv.__CF_USER_TEXT_ENCODING;
    }
    assert.deepEqual(childEnv, launch.env);
    assert.deepEqual(output.slice(1), ['stdin']);
    assert.deepEqual(errors, ['stderr']);
    assert.doesNotThrow(() => write?.('after exit'));
  } finally {
    closeSync(fd);
    if (previous === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous;
    }
  }
});

test('reports missing and non-executable files without exposing launch parameters', async () => {
  const launch = settings('');
  for (const [file, code] of [
    [`${process.execPath}.host-runner-missing-test`, 'ENOENT'],
    [import.meta.filename, 'EACCES'],
  ] as const) {
    await assert.rejects(
      runHostProcess({ ...launch, file }, listener(), AbortSignal.timeout(10_000)),
      (error: Error) => {
        assert.match(error.message, /Could not start/);
        assert.equal((error.cause as NodeJS.ErrnoException).code, code);
        return true;
      },
    );
  }
});

test('refuses UID or GID zero when running as root', async (context) => {
  const unixProcess = process as typeof process & { getuid: () => number };
  context.mock.method(unixProcess, 'getuid', () => 0);
  const launch = settings('process.exit(99)');
  for (const identity of [
    { uid: 0, gid: 1234 },
    { uid: 1234, gid: 0 },
  ]) {
    await assert.rejects(
      runHostProcess({ ...launch, ...identity }, listener(), AbortSignal.timeout(10_000)),
      /cannot start an MCP with UID or GID 0/,
    );
  }
});

test('does not spawn on an already aborted signal', async () => {
  const code = await runHostProcess(
    settings('process.exit(99)'),
    listener({ onStarted: () => assert.fail('The MCP started after abort.') }),
    AbortSignal.abort(),
  );
  assert.equal(code, term);
});

test('returns 128 plus the signal number from a signal exit', async () => {
  const code = await runHostProcess(
    settings("process.kill(process.pid, 'SIGTERM')"),
    listener(),
    new AbortController().signal,
  );
  assert.equal(code, term);
});

test('tolerates a closed stdin and subsequent writes', async () => {
  let write: ((line: string) => void) | undefined;
  const code = await runHostProcess(
    settings("require('node:fs').closeSync(0); console.log('closed'); setTimeout(() => {}, 100)"),
    listener({
      onStarted: (send) => {
        write = send;
      },
      onOutput: () => {
        write?.('closed');
        write?.('still closed');
      },
    }),
    new AbortController().signal,
  );
  assert.equal(code, 0);
});

for (const stream of ['stdout', 'stderr']) {
  test(`rejects an oversized ${stream} line`, async () => {
    const launch = settings(
      `process.${stream}.write(Buffer.alloc(${MAX_MESSAGE_BYTES / 2 + 1}, 97)); setInterval(() => {}, 1000)`,
    );
    await assert.rejects(runHostProcess(launch, listener(), AbortSignal.timeout(10_000)), (error: Error) => {
      assert.ok(error.cause instanceof Error);
      assert.match(error.cause.message, /more than 8388608 bytes/);
      return true;
    });
  });
}

test('stops a slow reader when more than 64 MiB is queued', async () => {
  const line = 'x'.repeat(8 * 1024 * 1024);
  await assert.rejects(
    runHostProcess(
      settings('setInterval(() => {}, 1000)'),
      listener({
        onStarted: (write) => {
          for (let index = 0; index < 9; index++) {
            write(line);
          }
        },
      }),
      new AbortController().signal,
    ),
    /More than 64 MiB/,
  );
});

test('stops the child and grandchild in the group on abort', async () => {
  const abort = new AbortController();
  const pids: number[] = [];
  const helper = `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'console.log(process.pid); setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    process.on('SIGTERM', () => {});
    child.once('exit', () => process.exit(0));
    console.log(process.pid);
  `;
  const launch = settings(`
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(helper)}], { stdio: 'inherit' });
    process.on('SIGTERM', () => {});
    child.once('exit', () => process.exit(0));
    console.log(process.pid);
  `);
  const code = await runHostProcess(
    launch,
    listener({
      onOutput: (line) => {
        pids.push(Number(line));
        if (pids.length === 3) {
          abort.abort();
        }
      },
    }),
    AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
  );
  assert.equal(code, 0);
  assert.equal(pids.length, 3);
  pids.forEach(assertGone);
});

test('cleans up the group when its main process exits first', async () => {
  const pids: number[] = [];
  const launch = settings(`
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    child.once('spawn', () => {
      process.stdout.write(String(child.pid) + '\\n', () => process.exit(12));
    });
  `);
  assert.equal(
    await runHostProcess(
      launch,
      listener({ onOutput: (line) => pids.push(Number(line)) }),
      new AbortController().signal,
    ),
    12,
  );
  assert.equal(pids.length, 1);
  assertGone(pids[0]!);
});

test('escalates via the unprivileged helper when a process ignores SIGTERM', async (context) => {
  const abort = new AbortController();
  let pid = 0;
  let abortedAt = 0;
  const launch = settings("process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 1000)");
  const unixProcess = process as typeof process & { getuid: () => number };
  context.mock.method(unixProcess, 'getuid', () => 0);
  const probe = process.kill.bind(process);
  const signals: (number | NodeJS.Signals | undefined)[] = [];
  context.mock.method(process, 'kill', (target: number, signal?: number | NodeJS.Signals) => {
    signals.push(signal);
    return probe(target, signal);
  });
  const code = await runHostProcess(
    launch,
    listener({
      onOutput: (line) => {
        pid = Number(line);
        abortedAt = performance.now();
        abort.abort();
      },
    }),
    AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
  );
  assert.equal(code, kill);
  assert.ok(performance.now() - abortedAt >= 4_900);
  assert.ok(signals.length >= 2);
  assert.ok(signals.every((signal) => signal === 0));
  assertGone(pid);
});
