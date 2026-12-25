import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { LauncherMessage } from '@mcp-platform/shared';
import pino from 'pino';
import { WebSocket } from 'ws';
import { type LauncherServerOptions, startLauncherServer } from './launcher-server.ts';

const launch = {
  mcp: 'echo',
  source: { type: 'package', command: 'npx', args: [] },
  env: { TOKEN: 'secret' },
  allow: [],
};
const echo: LauncherServerOptions['runner']['run'] = (_launch, listener, signal) =>
  new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
    listener.onStarted((line) => (line === 'exit' ? resolve(3) : listener.onOutput(line)));
  });

async function setup(t: TestContext, runner: Partial<LauncherServerOptions['runner']> = {}) {
  // Short, because macOS allows only about 100 characters for a socket.
  const dir = await mkdtemp('/tmp/mcp-');
  const socketPath = join(dir, 'l.sock');
  const logs: string[] = [];
  const logger = pino({ level: 'debug' }, { write: (line: string) => void logs.push(line) });
  const server = await startLauncherServer({
    socketPath,
    runner: { run: echo, keepCaches: async () => {}, ...runner },
    logger,
  });
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true });
  });
  /** Sends the messages, and returns all answers when the Launcher closes the connection. */
  const talk = async (...messages: object[]) => {
    const socket = new WebSocket(`ws+unix://${socketPath}:/`);
    const answers: LauncherMessage[] = [];
    const closed = once(socket, 'close');
    await once(socket, 'open');
    socket.on('message', (data) => {
      answers.push(JSON.parse(data.toString()));
      const next = messages.shift();
      if (next) {
        socket.send(JSON.stringify(next));
      }
    });
    socket.send(JSON.stringify(messages.shift()));
    await closed;
    return answers;
  };
  return { talk, logs, socketPath };
}

test('runs an MCP and passes its lines through', async (t) => {
  const { talk, logs } = await setup(t);
  const answers = await talk(
    { type: 'start', launch },
    { type: 'input', line: 'hello' },
    { type: 'input', line: 'exit' },
  );
  assert.deepEqual(answers, [{ type: 'started' }, { type: 'output', line: 'hello' }, { type: 'exited', exitCode: 3 }]);
  assert.equal(logs.join('').includes('secret'), false);
});

test('refuses unsafe and unexpected messages, and never starts them', async (t) => {
  let runs = 0;
  const { talk, logs } = await setup(t, {
    run: async (...args) => {
      runs++;
      return echo(...args);
    },
  });
  const refused = [{ type: 'failed', message: 'The Launcher refused this message, because it is not allowed.' }];
  assert.deepEqual(await talk({ type: 'start', launch: { ...launch, privileged: true } }), refused);
  assert.deepEqual(await talk({ type: 'start', launch: { ...launch, binds: ['/:/host'] } }), refused);
  assert.deepEqual(await talk({ type: 'input', line: 'too early' }), refused);
  assert.deepEqual(await talk({ type: 'exec', command: 'sh' }), refused);
  assert.equal(runs, 0);
  assert.deepEqual(await talk({ type: 'start', launch }, { type: 'start', launch }), [{ type: 'started' }, ...refused]);
  assert.equal(runs, 1);
  assert.equal(logs.join('').includes('secret'), false);
});

test('stops the MCP when the Relay closes the connection', async (t) => {
  const stopped = Promise.withResolvers<unknown>();
  const { socketPath } = await setup(t, {
    run: (request, listener, signal) => {
      signal.addEventListener('abort', () => stopped.resolve(signal.reason));
      return echo(request, listener, signal);
    },
  });
  const socket = new WebSocket(`ws+unix://${socketPath}:/`);
  await once(socket, 'open');
  socket.send(JSON.stringify({ type: 'start', launch }));
  await once(socket, 'message');
  socket.close();
  assert.match(String(await stopped.promise), /Relay closed/);
});

test('deletes old caches, and reports why a start failed', async (t) => {
  const kept: string[][] = [];
  const { talk } = await setup(t, {
    keepCaches: async (mcps) => void kept.push(mcps),
    run: async () => {
      throw new Error('no such image');
    },
  });
  assert.deepEqual(await talk({ type: 'keep', mcps: ['echo'] }), [{ type: 'done' }]);
  assert.deepEqual(kept, [['echo']]);
  assert.deepEqual(await talk({ type: 'start', launch }), [{ type: 'failed', message: 'no such image' }]);
});
