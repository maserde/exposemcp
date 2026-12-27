import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { type TestContext, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { AuditToolCall } from '@exposemcp/hub/audit/audit-log.ts';
import { HttpProblem, sendProblem } from '@exposemcp/hub/http/problem.ts';
import { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import { HubConnection, type ToolCall } from '@exposemcp/relay/hub-connection/hub-connection.ts';
import { McpRegistry } from '@exposemcp/relay/mcp-registry.ts';
import { CallError, createKeyPair, type McpSummary, type ToolResult } from '@exposemcp/shared';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Client as OldClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as OldTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fastify from 'fastify';
import pino from 'pino';
import { WebSocketServer } from 'ws';
import { registerMcpEndpoint } from './mcp-endpoint.ts';

interface FixtureTool {
  [key: string]: unknown;
  name: string;
  inputSchema: FixtureInputSchema;
  annotations: FixtureToolAnnotations;
}
interface FixtureInputSchema {
  type: 'object';
  [key: string]: unknown;
}
interface FixtureToolAnnotations {
  readOnlyHint: boolean;
}
interface FixtureTarget {
  relayId: string;
  mcp: string;
}
interface RunningTools {
  running: number;
  stopped: unknown[];
}
type ListToolsResult = Awaited<ReturnType<Client['listTools']>> | Awaited<ReturnType<OldClient['listTools']>>;
type CallToolResult = Awaited<ReturnType<Client['callTool']>> | Awaited<ReturnType<OldClient['callTool']>>;
interface FixtureClient {
  list: () => Promise<ListToolsResult>;
  call: (name: string, args?: Record<string, unknown>, options?: object) => Promise<CallToolResult>;
  sessionId: string | undefined;
}
interface McpEndpointFixture {
  relay: HubConnection;
  relays: RelayConnections;
  target: FixtureTarget;
  events: Record<string, any>[];
  state: RunningTools;
  url: URL;
  connect: (version: 'old' | 'new', key?: string) => Promise<FixtureClient>;
  recorded: AuditToolCall[];
}

const tool = (name: string): FixtureTool => ({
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

interface McpTestOptions {
  reported?: McpSummary[];
  callTool?: (call: ToolCall) => Promise<ToolResult>;
}

/** Starts a real Hub-to-Relay connection, with optional tools for targeted regressions. */
async function setup(t: TestContext, options: McpTestOptions = {}): Promise<McpEndpointFixture> {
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
  const callTool = async ({ tool: name, arguments: args, signal, onProgress }: ToolCall): Promise<ToolResult> => {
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
    mcps: () => options.reported ?? mcps,
    managementLevel: () => 'off',
    manage: async () => ({ status: 'refused' as const, code: 'not_allowed' as const }),
    callTool: options.callTool ?? callTool,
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
  const connect = async (version: 'old' | 'new', key: string = 'a'): Promise<FixtureClient> => {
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
  return { relay, relays, target, events, state, url, connect, recorded };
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
    const expectCode = async (code: string, run: () => Promise<unknown>): Promise<Record<string, any>[]> => {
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
  const post = (headers: Record<string, string>): Promise<Response> =>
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

for (const version of ['old', 'new'] as const) {
  test(`${version} client: long names stay exact on the wire and are short in logs`, async (t) => {
    const prefix = 'a'.repeat(200);
    const known = `${prefix}-known`;
    const unknown = `${prefix}-unknown`;
    const calls: string[] = [];
    const { connect, events, recorded } = await setup(t, {
      reported: [{ ...mcps[0]!, tools: [tool(prefix), tool(known)] }],
      callTool: async ({ tool: name, arguments: args }: ToolCall): Promise<ToolResult> => {
        calls.push(name);
        if (args.fail) {
          throw new CallError('internal_error', `Could not run ${name}.`);
        }
        return { content: [{ type: 'text', text: name }] };
      },
    });
    const client = await connect(version);
    assert.deepEqual((await client.call(known)).content, [{ type: 'text', text: known }]);
    await assert.rejects(client.call(unknown), { message: new RegExp(`${unknown}.*tool_not_found`) });
    await assert.rejects(client.call(known, { fail: true }), { message: new RegExp(`${known}.*internal_error`) });
    assert.deepEqual(calls, [known, known]);
    assert.deepEqual(
      recorded.map(({ tool }) => tool),
      [prefix, prefix, prefix],
    );
    const logs = events.filter(({ event }) =>
      ['tool_call_started', 'tool_call_finished', 'tool_call_failed'].includes(event),
    );
    assert.ok(logs.every(({ tool }) => tool === prefix));
    assert.ok(!JSON.stringify(events).includes(known));
    assert.ok(!JSON.stringify(events).includes(unknown));
  });
}

test('the Relay sends the exact long name to a real stdio MCP without logging its protocol error', async (t) => {
  const name = `${'a'.repeat(200)}-stdio`;
  const relayLogs: string[] = [];
  const registry = new McpRegistry(
    pino(
      {},
      {
        write: (line: string): void => {
          relayLogs.push(line);
        },
      },
    ),
    () => {},
  );
  t.after(() => registry.close());
  registry.apply([
    {
      name: 'dummy',
      command: process.execPath,
      args: [fileURLToPath(new URL('../../../../relay/src/testing/stdio-mcp.ts', import.meta.url)), '--long-tool'],
    },
  ]);
  const deadline = Date.now() + 5_000;
  while (registry.mcps()[0]?.status !== 'online') {
    assert.ok(Date.now() < deadline, 'The stdio MCP did not come online.');
    await sleep(10);
  }
  const { connect, events } = await setup(t, {
    reported: registry.mcps(),
    callTool: (call) => registry.callTool(call),
  });
  const client = await connect('new');
  assert.deepEqual((await client.call(name)).content, [{ type: 'text', text: name }]);
  await assert.rejects(client.call(name, { fail: true }), {
    message: /MCP tool call failed at the protocol level.*internal_error/,
  });
  assert.ok(!JSON.stringify(events).includes(name));
  assert.ok(!relayLogs.join('').includes(name));
});
