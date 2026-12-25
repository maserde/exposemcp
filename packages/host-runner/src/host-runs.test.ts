import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  CLOSE_CODES,
  type HostLaunch,
  type RunnerMessage,
  type RunnerRequest,
  runnerMessageSchema,
} from '@mcp-platform/shared';
import pino from 'pino';
import type { WebSocket } from 'ws';
import type { ProcessListener, ProcessSettings } from './host-process.ts';
import { HostRuns, type HostRunsOptions } from './host-runs.ts';

const launch: HostLaunch = {
  mcp: 'example',
  command: '/test-command',
  args: ['private-argument'],
  env: { SECRET: 'fake-private-env' },
};
const settings: ProcessSettings = {
  file: launch.command,
  args: launch.args,
  env: launch.env,
  cwd: '/',
  uid: 1,
  gid: 1,
};

/** Provides the WebSocket events and send buffer used by HostRuns, without binding a port. */
class Socket extends EventEmitter {
  readonly OPEN = 1;
  readyState = this.OPEN;
  bufferedAmount = 0;
  closeCode?: number;
  readonly messages: RunnerMessage[] = [];

  /** Loads the runner's response without writing any output to the terminal. */
  send(text: string): void {
    this.messages.push(runnerMessageSchema.parse(JSON.parse(text)));
  }

  /** Delivers a Relay request as a WebSocket message. */
  request(request: RunnerRequest): void {
    this.emit('message', Buffer.from(JSON.stringify(request)));
  }

  /** Requests one run. */
  start(id: string, mcp = launch.mcp): void {
    this.request({ type: 'start', id, launch: { ...launch, mcp } });
  }

  /** Delivers the socket-close event. */
  close(code = 1000): void {
    this.closeCode = code;
    this.readyState = 3;
    this.emit('close', code);
  }

  /** Simulates a lost connection. */
  terminate(): void {
    this.close(1006);
  }
}

interface Invocation {
  events: ProcessListener;
  signal: AbortSignal;
  input: string[];
  finish: PromiseWithResolvers<number>;
}

/** Records launches, socket traffic, and host logs without using a real child process. */
function fixture(options: Partial<HostRunsOptions> = {}) {
  const logs: string[] = [];
  const calls: Invocation[] = [];
  const runs = new HostRuns({
    logger: pino({ level: 'trace' }, { write: (line) => logs.push(line) }),
    prepare: async () => settings,
    run: async (actual, events, signal) => {
      assert.equal(actual, settings);
      const invocation = { events, signal, input: [] as string[], finish: Promise.withResolvers<number>() };
      calls.push(invocation);
      events.onStarted((line) => invocation.input.push(line));
      return invocation.finish.promise;
    },
    ...options,
  });
  const connect = () => {
    const socket = new Socket();
    runs.attach(socket as unknown as WebSocket);
    return socket;
  };
  return { logs, calls, runs, connect };
}

test('forwards run messages, ignores unknown IDs, and keeps launch and program data out of logs', async () => {
  const { connect, calls, runs, logs } = fixture();
  const socket = connect();
  socket.request({ type: 'input', id: 'unknown', line: 'ignored' });
  socket.request({ type: 'stop', id: 'unknown' });
  socket.start('run');
  await setImmediate();
  const call = calls[0]!;
  socket.request({ type: 'input', id: 'run', line: 'private-input' });
  assert.deepEqual(call.input, ['private-input']);
  call.events.onOutput('private-output');
  call.events.onLog('fake-private-env');
  call.finish.resolve(11);
  await setImmediate();
  socket.request({ type: 'input', id: 'run', line: 'ignored' });
  socket.request({ type: 'stop', id: 'run' });
  assert.deepEqual(socket.messages, [
    { type: 'started', id: 'run' },
    { type: 'output', id: 'run', line: 'private-output' },
    { type: 'log', id: 'run', line: 'fake-private-env' },
    { type: 'exited', id: 'run', exitCode: 11 },
  ]);
  assert.deepEqual(call.input, ['private-input']);
  assert.equal(socket.closeCode, undefined);
  const text = logs.join('');
  assert.match(text, /host_run_started.*example/);
  assert.match(text, /host_run_ended.*example/);
  assert.doesNotMatch(text, /private-|test-command|SECRET/);
  await runs.close();
});

test('forwards the actionable approval error and logs a redacted message without launching', async () => {
  const message = 'Approval needed. Private detail: fake-private-env';
  const { connect, calls, runs, logs } = fixture({
    prepare: async () => {
      throw new Error(message);
    },
  });
  const socket = connect();
  socket.start('denied');
  await setImmediate();
  assert.deepEqual(socket.messages, [{ type: 'failed', id: 'denied', message }]);
  assert.equal(calls.length, 0);
  const failure = logs.map((line) => JSON.parse(line)).find(({ event }) => event === 'host_run_failed');
  assert.equal(failure?.stage, 'prepare');
  assert.equal(failure?.errorMessage, 'Approval needed. Private detail: [redacted]');
  assert.doesNotMatch(logs.join(''), /fake-private-env/);
  await runs.close();
});

test('logs a process failure and selected spawn fields without logging arguments', async () => {
  const { connect, runs, calls, logs } = fixture();
  const socket = connect();
  socket.start('failure');
  await setImmediate();
  const cause = Object.assign(new Error('spawn failed'), {
    code: 'ENOENT',
    syscall: 'spawn /test-command',
    spawnargs: launch.args,
  });
  const message = 'Could not start the MCP.';
  calls[0]!.finish.reject(new Error(message, { cause }));
  await setImmediate();
  assert.deepEqual(socket.messages.at(-1), { type: 'failed', id: 'failure', message });
  const failure = logs.map((line) => JSON.parse(line)).find(({ event }) => event === 'host_run_failed');
  assert.equal(failure?.stage, 'process');
  assert.equal(failure?.errorMessage, message);
  assert.equal(failure?.causeCode, 'ENOENT');
  assert.equal(failure?.causeSyscall, 'spawn /test-command');
  assert.doesNotMatch(logs.join(''), /private-argument|spawnargs/);
  await runs.close();
});

test('logs why sending failed without logging the runner message', async () => {
  const { connect, runs, logs } = fixture();
  const socket = connect();
  socket.bufferedAmount = 64 * 1024 * 1024;
  runs.approvalChanged('private-mcp-name');
  const failure = logs.map((line) => JSON.parse(line)).find(({ event }) => event === 'host_run_send_failed');
  assert.equal(failure?.errorMessage, 'The Relay is not reading host runner messages.');
  assert.doesNotMatch(logs.join(''), /private-mcp-name/);
  assert.equal(socket.closeCode, 1006);
  await runs.close();
});

for (const bytes of ['not json', '{"type":"input","id":"run","line":1}']) {
  test('closes on invalid syntax or an invalid request shape', async () => {
    const { connect, calls, runs } = fixture();
    const socket = connect();
    socket.start('run');
    await setImmediate();
    socket.emit('message', Buffer.from(bytes));
    assert.equal(socket.closeCode, CLOSE_CODES.protocolError);
    assert.ok(calls[0]!.signal.aborted);
    calls[0]!.finish.resolve(0);
    await runs.close();
  });
}

test('rejects a duplicate start ID even during approval preparation', async () => {
  const prepared = Promise.withResolvers<ProcessSettings>();
  const { connect, calls, runs } = fixture({ prepare: () => prepared.promise });
  const socket = connect();
  socket.start('same-id');
  await setImmediate();
  socket.start('same-id', 'different');
  assert.equal(socket.closeCode, CLOSE_CODES.protocolError);
  prepared.resolve(settings);
  await runs.close();
  assert.equal(calls.length, 0);
});

for (const action of ['stop', 'disconnect'] as const) {
  test(`${action} during approval preparation prevents launch`, async () => {
    const prepared = Promise.withResolvers<ProcessSettings>();
    const entered = Promise.withResolvers<void>();
    const { connect, calls, runs } = fixture({
      prepare: () => {
        entered.resolve();
        return prepared.promise;
      },
    });
    const socket = connect();
    socket.start('waiting');
    await entered.promise;
    if (action === 'stop') {
      socket.request({ type: 'stop', id: 'waiting' });
    } else {
      socket.close();
    }
    prepared.resolve(settings);
    await setImmediate();
    assert.equal(calls.length, 0);
    assert.deepEqual(socket.messages, action === 'stop' ? [{ type: 'exited', id: 'waiting', exitCode: 0 }] : []);
    await runs.close();
  });
}

test('serializes the same MCP across sockets and keeps other MCPs independent', async () => {
  const { connect, calls, runs } = fixture();
  const first = connect();
  first.start('same-id');
  await setImmediate();
  first.close();
  const second = connect();
  second.start('same-id');
  second.start('other', 'other-mcp');
  await setImmediate();
  assert.equal(calls.length, 2);
  assert.ok(calls[0]!.signal.aborted);
  assert.deepEqual(second.messages, [{ type: 'started', id: 'other' }]);
  calls[0]!.finish.resolve(0);
  await setImmediate();
  assert.equal(calls.length, 3);
  assert.deepEqual(second.messages.at(-1), { type: 'started', id: 'same-id' });
  second.request({ type: 'stop', id: 'same-id' });
  assert.ok(calls[2]!.signal.aborted);
  assert.ok(!calls[1]!.signal.aborted);
  const closed = runs.close();
  assert.ok(calls[1]!.signal.aborted);
  calls[1]!.finish.resolve(0);
  calls[2]!.finish.resolve(0);
  await closed;
});

test('approval changes stop only the affected MCP and notify the Relay', async () => {
  const { connect, calls, runs } = fixture();
  const socket = connect();
  socket.start('changed');
  socket.start('unaffected', 'other');
  await setImmediate();
  runs.approvalChanged(launch.mcp);
  assert.ok(calls[0]!.signal.aborted);
  assert.ok(!calls[1]!.signal.aborted);
  assert.deepEqual(socket.messages.at(-1), { type: 'approval_changed', mcp: launch.mcp });
  for (const call of calls) {
    call.finish.resolve(0);
  }
  await runs.close();
});

test('limits runs across sockets and releases the slots of finished runs', async () => {
  const { connect, calls, runs } = fixture();
  const first = connect();
  for (let index = 0; index < 50; index++) {
    first.start(`run-${index}`, `mcp-${index}`);
  }
  const second = connect();
  second.start('overflow');
  await setImmediate();
  assert.equal(calls.length, 50);
  assert.equal(second.messages[0]?.type, 'failed');
  calls[0]!.finish.resolve(0);
  await setImmediate();
  second.start('now-fits');
  await setImmediate();
  assert.equal(calls.length, 51);
  assert.deepEqual(second.messages.at(-1), { type: 'started', id: 'now-fits' });
  for (const call of calls) {
    call.finish.resolve(0);
  }
  await runs.close();
});
