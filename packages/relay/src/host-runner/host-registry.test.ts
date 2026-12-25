import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { CallError, CLOSE_CODES, sendMessage } from '@mcp-platform/shared';
import { isJSONRPCRequest, parseJSONRPCMessage } from '@modelcontextprotocol/client';
import pino from 'pino';
import type { WebSocket } from 'ws';
import { McpRegistry } from '../mcp-registry.ts';
import { startFakeRunner } from '../testing/fake-runner.ts';
import { issueRunnerToken } from './pairing-store.ts';
import { RunnerServer } from './runner-server.ts';

/** Waits for state to reach the requested value. */
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'Expected a host MCP update');
    await sleep(10);
  }
}

/** Sends the fixture's legacy JSON-RPC response on the run that made the request. */
function reply(socket: WebSocket, id: string, name: string, line: string): void {
  const request = parseJSONRPCMessage(JSON.parse(line));
  if (!isJSONRPCRequest(request)) {
    return;
  }
  const base = { jsonrpc: '2.0', id: request.id };
  let result: object;
  switch (request.method) {
    case 'server/discover':
      sendMessage(socket, {
        type: 'output',
        id,
        line: JSON.stringify({ ...base, error: { code: -32601, message: 'Method not found' } }),
      });
      return;
    case 'initialize':
      result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name, version: '1' } };
      break;
    case 'tools/list':
      result = { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] };
      break;
    case 'tools/call':
      result = { content: [{ type: 'text', text: `tool-result-${name}` }] };
      break;
    case 'ping':
      result = {};
      break;
    default:
      assert.fail('Unexpected request from the MCP client');
  }
  sendMessage(socket, { type: 'output', id, line: JSON.stringify({ ...base, result }) });
}

test('routes host calls by run ID and recovers after refusal, approval changes and a lost socket', {
  timeout: 12_000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'runner-registry-'));
  const file = join(dir, 'runner.json');
  const logs: string[] = [];
  const logger = pino({ level: 'debug' }, { write: (line) => logs.push(line) });
  const server = new RunnerServer({
    file,
    port: 0,
    logger,
    onChange: () => registry.runnerChanged(),
    onApproval: (mcp) => registry.restartHost(mcp),
  });
  const registry = new McpRegistry(logger, () => {}, undefined, server);
  t.after(async () => {
    try {
      await registry.close();
    } finally {
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
  const port = await server.start();
  const envSecret = 'fixture-host-env';
  const arg = 'fixture-host-arg';
  const approval = 'Run: sudo relay-host approve one';
  const starts: string[] = [];
  const runs = new Map<string, string>();
  const held = Promise.withResolvers<void>();
  const stopRequested = Promise.withResolvers<() => void>();
  let approved = false;
  let hold = false;
  let holdStop = false;
  registry.apply([
    { name: 'one', runtime: 'host', command: 'node', args: [arg], env: { TOKEN: envSecret } },
    { name: 'two', runtime: 'host', command: 'uvx', args: ['example==1.2.3'] },
    { name: 'unpinned', runtime: 'host', command: 'npx', args: ['example@latest'] },
  ]);
  await assert.rejects(
    registry.callTool({
      requestId: 'not-connected',
      mcp: 'one',
      tool: 'echo',
      arguments: {},
      signal: t.signal,
      onProgress: () => {},
    }),
    { code: 'mcp_unavailable' },
  );
  const { token } = await issueRunnerToken(file);
  const fake = await startFakeRunner(t, `http://127.0.0.1:${port}`, token, (request, socket) => {
    const { id } = request;
    if (request.type === 'start') {
      const { mcp } = request.launch;
      starts.push(mcp);
      if (mcp === 'one' && !approved) {
        sendMessage(socket, { type: 'log', id, line: `${envSecret} ${arg}` });
        sendMessage(socket, { type: 'failed', id, message: approval });
        return;
      }
      runs.set(id, mcp);
      sendMessage(socket, { type: 'started', id });
      return;
    }
    const name = runs.get(id);
    assert.ok(name);
    if (request.type === 'stop') {
      const exit = () => {
        runs.delete(id);
        sendMessage(socket, { type: 'exited', id, exitCode: 0 });
      };
      if (holdStop && name === 'one') {
        stopRequested.resolve(exit);
      } else {
        exit();
      }
      return;
    }
    const incoming = parseJSONRPCMessage(JSON.parse(request.line));
    if (hold && isJSONRPCRequest(incoming) && incoming.method === 'tools/call') {
      held.resolve();
      return;
    }
    reply(socket, id, name, request.line);
  });
  const online = (name: string) => registry.mcps().some((mcp) => mcp.name === name && mcp.status === 'online');
  const count = (name: string) => starts.filter((started) => started === name).length;
  const call = (mcp: string) =>
    registry.callTool({ requestId: mcp, mcp, tool: 'echo', arguments: {}, signal: t.signal, onProgress: () => {} });
  await until(() => online('two') && logs.some((line) => line.includes(approval)));
  assert.equal(online('one'), false);
  assert.equal(online('unpinned'), false);
  assert.equal(count('unpinned'), 0);
  assert.ok(logs.some((line) => line.includes('Host MCPs need a fixed version')));
  assert.ok(logs.some((line) => line.includes('Run: docker compose exec relay relay runner pair')));

  approved = true;
  fake.send({ type: 'approval_changed', mcp: 'one' });
  await until(() => online('one'));
  assert.equal(count('two'), 1);
  fake.send({ type: 'failed', id: 'unknown-run', message: 'Unknown run must be ignored' });
  const outcomes = await Promise.all([call('one'), call('two')]);
  assert.deepEqual(
    outcomes.map(({ content }) => content),
    [[{ type: 'text', text: 'tool-result-one' }], [{ type: 'text', text: 'tool-result-two' }]],
  );

  holdStop = true;
  fake.send({ type: 'approval_changed', mcp: 'one' });
  const exit = await stopRequested.promise;
  assert.equal(count('one'), 2);
  holdStop = false;
  exit();
  await until(() => count('one') === 3 && online('one'));

  hold = true;
  const calling = call('one');
  const failed = assert.rejects(calling, (error) => error instanceof CallError && error.code === 'mcp_unavailable');
  await held.promise;
  hold = false;
  fake.connection.socket?.terminate();
  await failed;
  await until(() => online('one') && online('two'));
  assert.ok(logs.some((line) => line.includes('paired but not connected')));

  const socket = fake.connection.socket;
  assert.ok(socket);
  const closed = once(socket, 'close');
  socket.send(JSON.stringify({ type: 'not-a-runner-message' }));
  assert.equal((await closed)[0], CLOSE_CODES.protocolError);
  await until(() => online('one') && online('two'));
  assert.deepEqual((await call('one')).content, [{ type: 'text', text: 'tool-result-one' }]);

  for (const secret of [
    token,
    fake.identity.keyPair.privateKey.d,
    envSecret,
    arg,
    'tool-result-one',
    'tool-result-two',
    'Unknown run must be ignored',
  ]) {
    assert.ok(!logs.some((line) => line.includes(secret)), 'Sensitive launch or tool data reached a log line');
  }
});
