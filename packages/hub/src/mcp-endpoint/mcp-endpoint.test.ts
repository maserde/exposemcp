import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { type TestContext, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { CallError, createKeyPair, type McpSummary } from '@exposemcp/shared';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Client as OldClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as OldTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fastify from 'fastify';
import pino from 'pino';
import { WebSocketServer } from 'ws';
import { HubConnection, type ToolCall } from '../../../relay/src/hub-connection/hub-connection.ts';
import type { AuditToolCall } from '../audit/audit-log.ts';
import { HttpProblem, sendProblem } from '../http/problem.ts';
import { RelayConnections } from '../relays/relay-connections.ts';
import { registerMcpEndpoint } from './mcp-endpoint.ts';

const tool = (name: string) => ({
  name,
  inputSchema: { type: 'object' as const },
  annotations: { readOnlyHint: true },
});
const mcps: McpSummary[] = [
  {
    name: 'dummy',
    status: 'online',
    protocolVersion: '2026-07-28',
    tools: ['echo', 'fail', 'slow', 'broken'].map(tool),
  },
  { name: 'stopped', status: 'offline', protocolVersion: null, tools: [] },
];

async function setup(t: TestContext) {
  const events: Record<string, any>[] = [];
  const logger = pino(
    { level: 'debug', serializers: { error: pino.stdSerializers.err } },
    { write: (line: string) => void events.push(JSON.parse(line)) },
  );
  const [hubKeys, relayKeys] = await Promise.all([createKeyPair(), createKeyPair()]);
  const relays = new RelayConnections({
    identity: () => ({ keyPair: hubKeys, keyChanges: [] }),
    findPublicKey: async () => relayKeys.publicKey,
    logger,
  });
  const target = { relayId: 'rly_1', mcp: 'dummy' };
  const app = fastify({ genReqId: () => randomUUID() });
  app.setErrorHandler(sendProblem);
  const recorded: AuditToolCall[] = [];
  registerMcpEndpoint(app, {
    relays,
    logger,
    activity: undefined,
    audit: { record: async (entry) => void recorded.push(entry) },
    authorize: async ({ headers }) => {
      const credentialId = /^Bearer key_(\w+)$/.exec(headers.authorization ?? '')?.[1];
      if (!credentialId) {
        throw new HttpProblem(401, 'unauthenticated', 'A valid credential is needed.');
      }
      return {
        ...target,
        credentialId,
        credentialName: 'test',
        credentialType: 'api_key',
        userEmail: null,
        mcpId: 'mcp_test',
        clientId: null,
        logInputs: false,
        allows: () => true,
      };
    },
  });
  const webSockets = new WebSocketServer({ server: app.server });
  webSockets.on('connection', (socket) => void relays.accept(socket));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  const state = { running: 0, stopped: [] as unknown[] };
  const callTool = async ({ tool: name, arguments: args, signal, onProgress }: ToolCall) => {
    if (name === 'fail') {
      return { isError: true, content: [{ type: 'text', text: 'real cause 42' }] };
    }
    if (name === 'broken') {
      throw new CallError('mcp_unavailable', 'The MCP "dummy" is offline.');
    }
    if (name === 'slow') {
      state.running++;
      for (let i = 1; i <= Number(args.steps); i++) {
        if (signal.aborted) {
          state.stopped.push(args.who);
          throw new CallError('cancelled', 'stopped');
        }
        onProgress({ progress: i });
        await sleep(20);
      }
    }
    return { content: [{ type: 'text', text: String(args.text ?? 'done') }] };
  };
  const relay = new HubConnection({
    url: `ws://127.0.0.1:${port}`,
    relayId: 'rly_1',
    keyPair: relayKeys,
    hubPublicKey: hubKeys.publicKey,
    onHubKeyChange: async () => {},
    mcps: () => mcps,
    callTool,
    logger,
  });
  relay.start();
  t.after(async () => {
    relay.close();
    relays.close();
    await app.close();
  });
  for (let i = 0; i < 200 && !relays.isOnline('rly_1'); i++) {
    await sleep(10);
  }
  const url = new URL(`http://127.0.0.1:${port}/mcp`);
  const connect = async (version: 'old' | 'new', key = 'a') => {
    const requestInit = { headers: { authorization: `Bearer key_${key}` } };
    if (version === 'new') {
      const client = new Client(
        { name: 'test', version: '1' },
        { versionNegotiation: { mode: { pin: '2026-07-28' } } },
      );
      await client.connect(new StreamableHTTPClientTransport(url, { requestInit }));
      t.after(() => client.close());
      return {
        list: () => client.listTools(),
        call: (name: string, args = {}, options = {}) => client.callTool({ name, arguments: args }, options),
        sessionId: undefined,
      };
    }
    const client = new OldClient({ name: 'test', version: '1' });
    const transport = new OldTransport(url, { requestInit });
    await client.connect(transport);
    t.after(() => client.close());
    return {
      list: () => client.listTools(),
      call: (name: string, args = {}, options = {}) => client.callTool({ name, arguments: args }, undefined, options),
      sessionId: transport.sessionId,
    };
  };
  return { relay, relays, target, events, state, url, connect };
}

for (const version of ['old', 'new'] as const) {
  test(`${version} client: list, call, tool error and progress`, async (t) => {
    const { connect } = await setup(t);
    const client = await connect(version);
    const { tools } = await client.list();
    assert.deepEqual(
      tools.map(({ name }) => name),
      ['echo', 'fail', 'slow', 'broken'],
    );
    assert.equal(tools[0]!.annotations?.readOnlyHint, true);
    assert.deepEqual((await client.call('echo', { text: 'hé' })).content, [{ type: 'text', text: 'hé' }]);
    const failed = await client.call('fail');
    assert.equal(failed.isError, true);
    assert.match(JSON.stringify(failed.content), /real cause 42/);
    const progress: number[] = [];
    await client.call('slow', { steps: 4 }, { onprogress: (p: { progress: number }) => progress.push(p.progress) });
    assert.deepEqual(progress, [1, 2, 3, 4]);
  });

  test(`${version} client: cancel stops only its own call`, async (t) => {
    const { connect, state } = await setup(t);
    const [one, two, other] = [await connect(version), await connect(version), await connect(version, 'b')];
    const controller = new AbortController();
    const results = Promise.allSettled([
      one.call('slow', { steps: 30, who: 'one' }, { signal: controller.signal }),
      two.call('slow', { steps: 30, who: 'two' }),
      other.call('slow', { steps: 30, who: 'other' }),
    ]);
    while (state.running < 3) {
      await sleep(5);
    }
    controller.abort('stop');
    assert.deepEqual(
      (await results).map(({ status }) => status),
      ['rejected', 'fulfilled', 'fulfilled'],
    );
    assert.deepEqual(state.stopped, ['one']);
  });

  test(`${version} client: platform errors have a code and a requestId that is in the logs`, async (t) => {
    const { connect, target, relays, relay, events } = await setup(t);
    const client = await connect(version);
    const expectCode = async (code: string, run: () => Promise<unknown>) => {
      const error = await run().then(
        () => assert.fail('no error'),
        (cause: Error) => cause,
      );
      const requestId = new RegExp(`\\(${code}, requestId ([\\w-]+)\\)`).exec(error.message)?.[1];
      assert.ok(requestId, error.message);
      return events.filter((event) => event.requestId === requestId);
    };
    const logged = await expectCode('mcp_unavailable', () => client.call('broken'));
    assert.deepEqual(
      logged.filter(({ event }) => event === 'tool_call_failed').map(({ error }) => error.message),
      Array(2).fill('The MCP "dummy" is offline.'),
      'logged by the Hub and the Relay',
    );
    target.mcp = 'stopped';
    await expectCode('mcp_unavailable', () => client.call('echo'));
    target.mcp = 'unknown';
    await expectCode('mcp_not_found', () => client.list());
    target.mcp = 'dummy';
    relay.close();
    while (relays.isOnline('rly_1')) {
      await sleep(5);
    }
    await expectCode('relay_offline', () => client.call('echo'));
  });
}

test('another credential cannot cancel a call, even with the right session and call ID', async (t) => {
  const { connect, state, url } = await setup(t);
  const client = await connect('old');
  const result = client.call('slow', { steps: 20, who: 'victim' });
  while (state.running < 1) {
    await sleep(5);
  }
  for (const requestId of [0, 1, 2]) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer key_b',
        'mcp-session-id': client.sessionId!,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } }),
    });
    assert.equal(response.status, 202);
  }
  await result;
  assert.deepEqual(state.stopped, []);
});

test('an old or unknown session ID is accepted, and a missing credential is refused', async (t) => {
  const { url } = await setup(t);
  const post = (headers: Record<string, string>) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
  const stale = await post({ authorization: 'Bearer key_a', 'mcp-session-id': 'from-last-week' });
  assert.equal(stale.status, 200);
  assert.match(stale.headers.get('content-type') ?? '', /event-stream/);
  assert.match(await stale.text(), /"echo"/);
  const refused = await post({});
  const problem = (await refused.json()) as Record<string, unknown>;
  assert.deepEqual([refused.status, problem.code, problem.status], [401, 'unauthenticated', 401]);
  assert.equal(typeof problem.requestId, 'string');
});
