import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:os';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MAX_MESSAGE_BYTES, splitLines } from '@mcp-platform/shared';

const MAX_STDIN_BYTES = 64 * 1024 * 1024;
const TERM_MS = 5_000;
const KILL_MS = 2_000;
const POLL_MS = 25;

export interface ProcessSettings {
  /** An absolute path. */
  file: string;
  args: string[];
  /** The complete environment. Nothing of the runner's own environment is added. */
  env: Record<string, string>;
  cwd: string;
  uid: number;
  gid: number;
}

export interface ProcessListener {
  onStarted: (write: (line: string) => void) => void;
  onOutput: (line: string) => void;
  onLog: (line: string) => void;
}

type GroupSignal = 'SIGTERM' | 'SIGKILL';

/** Checks whether the runner has a real or effective root identity. */
function isRoot(): boolean {
  return process.getuid?.() === 0 || process.geteuid?.() === 0;
}

/** Checks a group without sending it a signal. */
function groupExists(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (cause) {
    switch ((cause as NodeJS.ErrnoException).code) {
      case 'ESRCH':
        return false;
      case 'EPERM':
        return true;
      default:
        throw new Error('Could not check the MCP process group.', { cause });
    }
  }
}

/** Sends a signal with the program user's permissions, never as root. */
async function signalGroup(pgid: number, signal: GroupSignal, uid: number, gid: number): Promise<void> {
  if (isRoot()) {
    const helper = spawn('/bin/kill', [`-${signal.slice(3)}`, '--', `-${pgid}`], {
      uid,
      gid,
      cwd: '/',
      env: {},
      stdio: 'ignore',
    });
    const [code] = await once(helper, 'exit');
    if (code !== 0) {
      throw new Error(`The ${signal} helper did not exit successfully.`);
    }
    return;
  }
  process.kill(-pgid, signal);
}

/** Waits for the group to disappear, without checking it again once it is gone. */
async function waitForGroup(pgid: number, deadline: number): Promise<boolean> {
  while (groupExists(pgid)) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      return false;
    }
    await delay(Math.min(POLL_MS, remaining));
  }
  return true;
}

/** Stops the group and reports a failure if cleanup cannot be confirmed in time. */
async function stopGroup(pgid: number, uid: number, gid: number): Promise<void> {
  if (!groupExists(pgid)) {
    return;
  }
  let signalError: unknown;
  const termDeadline = performance.now() + TERM_MS;
  try {
    await signalGroup(pgid, 'SIGTERM', uid, gid);
  } catch (cause) {
    signalError = cause;
  }
  if ((await waitForGroup(pgid, termDeadline)) || !groupExists(pgid)) {
    return;
  }
  const killDeadline = performance.now() + KILL_MS;
  try {
    await signalGroup(pgid, 'SIGKILL', uid, gid);
  } catch (cause) {
    signalError = cause;
  }
  if (!(await waitForGroup(pgid, killDeadline))) {
    throw new Error('The MCP process group did not go away after SIGKILL.', { cause: signalError });
  }
}

/** Runs an MCP until it exits or is stopped. Descendants that leave its group (for example, with setsid) can survive. */
export async function runHostProcess(
  settings: ProcessSettings,
  listener: ProcessListener,
  signal: AbortSignal,
): Promise<number> {
  const { file, args, env, cwd, uid, gid } = settings;
  if (isRoot() && (uid === 0 || gid === 0)) {
    throw new Error('The host runner cannot start an MCP with UID or GID 0.');
  }
  if (!isAbsolute(file)) {
    throw new Error('The MCP executable must have an absolute path.');
  }
  if (signal.aborted) {
    return 128 + constants.signals.SIGTERM;
  }

  const startError = (cause: unknown) =>
    new Error('Could not start the MCP. Check the executable, working directory and permissions.', { cause });
  const child = (() => {
    try {
      return spawn(file, args, { env, cwd, uid, gid, shell: false, detached: true, stdio: 'pipe' });
    } catch (cause) {
      throw startError(cause);
    }
  })();
  const stopping = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<void>();
  let stopped = false;
  let failure: Error | undefined;
  let exitCode: number | undefined;
  const stop = () => {
    if (!stopped) {
      stopped = true;
      child.stdin.destroy();
      stopping.resolve();
    }
  };
  const fail = (error: Error) => {
    failure ??= error;
    stop();
  };
  const write = (line: string) => {
    if (stopped || child.stdin.destroyed || child.stdin.writableEnded) {
      return;
    }
    if (child.stdin.writableLength + Buffer.byteLength(line) + 1 > MAX_STDIN_BYTES) {
      fail(new Error('The MCP is not reading its input. More than 64 MiB is waiting.'));
      return;
    }
    child.stdin.write(`${line}\n`);
  };
  child.stdin.on('error', (cause: NodeJS.ErrnoException) => {
    if (cause.code !== 'EPIPE') {
      fail(new Error('Could not write to MCP stdin.', { cause }));
    }
  });
  for (const [stream, receive] of [
    [child.stdout, listener.onOutput],
    [child.stderr, listener.onLog],
  ] as const) {
    const split = splitLines((line) => {
      if (!failure) {
        receive(line);
      }
    }, MAX_MESSAGE_BYTES / 2);
    stream.on('data', (chunk: Buffer) => {
      if (!failure) {
        try {
          split(chunk);
        } catch (cause) {
          fail(new Error('Could not read MCP output. A line may be too long.', { cause }));
        }
      }
    });
    stream.on('error', (cause) => fail(new Error('Could not read MCP output.', { cause })));
  }
  child.once('spawn', () => {
    if (!stopped) {
      try {
        listener.onStarted(write);
      } catch (cause) {
        fail(new Error('Could not announce the MCP start.', { cause }));
      }
    }
  });
  child.once('error', (cause) => fail(startError(cause)));
  child.once('exit', (code, exitSignal) => {
    exitCode = code ?? (exitSignal ? 128 + constants.signals[exitSignal] : undefined);
    stop();
  });
  child.once('close', settled.resolve);
  signal.addEventListener('abort', stop, { once: true });
  try {
    await stopping.promise;
    if (child.pid !== undefined) {
      await stopGroup(child.pid, uid, gid);
    }
    // An escaped descendant may hold a pipe open even though the group is gone.
    const drain = new AbortController();
    try {
      await Promise.race([settled.promise, delay(POLL_MS, undefined, { signal: drain.signal })]);
    } finally {
      drain.abort();
    }
    if (failure) {
      throw failure;
    }
    if (exitCode === undefined) {
      throw new Error('The MCP ended without an exit status.');
    }
    return exitCode;
  } finally {
    signal.removeEventListener('abort', stop);
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
  }
}
