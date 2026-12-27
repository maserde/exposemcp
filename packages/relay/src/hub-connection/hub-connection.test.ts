import assert from 'node:assert/strict';
import { getEventListeners, once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { type TestContext, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { HubIdentity } from '@exposemcp/hub/identity/hub-identity-store.ts';
import { type RelayCall, RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import type { ToolResult } from '@exposemcp/shared';
import {
  CallError,
  createKeyPair,
  type HubKeyChange,
  MAX_HUB_KEY_CHANGES,
  MAX_MESSAGE_BYTES,
  MAX_OPEN_CALLS,
  type ManagedResult,
  type McpSummary,
  type PublicKey,
  signHubKeyChange,
} from '@exposemcp/shared';
import { SdkErrorCode, SdkHttpError } from '@modelcontextprotocol/client';
import pino from 'pino';
import { type WebSocket, WebSocketServer } from 'ws';
import { HubConnection, type ToolCall } from './hub-connection.ts';

interface HubConnectionFixture {
  identity: HubIdentity;
  savedHubKeys: PublicKey[];
  relays: RelayConnections;
  relay: HubConnection;
  sockets: WebSocket[];
  events: Record<string, unknown>[];
  call: (change?: Partial<RelayCall>) => Promise<ToolResult>;
  connect: () => HubConnection;
  unpair: () => void;
  has: (event: string) => boolean;
}

const mcps: McpSummary[] = [{ name: 'dummy', status: 'online', protocolVersion: '2026-07-28', tools: [] }];
const text = (value: string): ToolResult => ({ content: [{ type: 'text', text: value }] });
const code =
  (expected: string): ((error: unknown) => boolean) =>
  (error: unknown) =>
    error instanceof CallError && error.code === expected;

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (condition()) {
      return;
    }
    await sleep(10);
  }
  throw new Error('The condition was not true within 3 seconds');
}

interface Setup {
  pairedKey?: PublicKey | null;
  trustedHubKey?: PublicKey;
  hubIdentity?: HubIdentity;
  heartbeatIntervalMs?: number;
  callTool?: (call: ToolCall) => Promise<ReturnType<typeof text>>;
  manage?: () => Promise<ManagedResult>;
}

async function setup(
  t: TestContext,
  { pairedKey, trustedHubKey, hubIdentity, heartbeatIntervalMs, callTool, manage }: Setup = {},
): Promise<HubConnectionFixture> {
  const [hubKeys, relayKeys] = await Promise.all([createKeyPair(), createKeyPair()]);
  const events: Record<string, unknown>[] = [];
  const logger = pino(
    { level: 'debug', serializers: { error: pino.stdSerializers.err } },
    { write: (line: string) => void events.push(JSON.parse(line)) },
  );
  const identity: HubIdentity = hubIdentity ?? { keyPair: hubKeys, keyChanges: [] };
  const savedHubKeys: PublicKey[] = [];
  let paired: PublicKey | null = pairedKey === undefined ? relayKeys.publicKey : pairedKey;
  const relays = new RelayConnections({
    identity: () => identity,
    findPublicKey: async () => paired,
    logger,
    heartbeatIntervalMs,
  });
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1', maxPayload: MAX_MESSAGE_BYTES });
  const sockets: WebSocket[] = [];
  server.on('connection', (socket) => {
    sockets.push(socket);
    void relays.accept(socket);
  });
  await once(server, 'listening');
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const options = {
    url,
    relayId: 'rly_1',
    keyPair: relayKeys,
    hubPublicKey: trustedHubKey ?? hubKeys.publicKey,
    onHubKeyChange: async (key: PublicKey) => void savedHubKeys.push(key),
    mcps: () => mcps,
    managementLevel: (): 'off' => 'off',
    manage: manage ?? (async () => ({ status: 'refused' as const, code: 'not_allowed' as const })),
    logger,
    heartbeatIntervalMs,
    callTool: callTool ?? (async ({ arguments: args }: ToolCall) => text(String(args.text))),
  };
  const connect = (): HubConnection => {
    const connection = new HubConnection(options);
    connection.start();
    t.after(() => connection.close());
    return connection;
  };
  const relay = connect();
  t.after(() => {
    relays.close();
    server.close();
  });
  const call = (change: Partial<RelayCall> = {}): Promise<ToolResult> =>
    relays.callTool({
      requestId: 'req_1',
      relayId: 'rly_1',
      mcp: 'dummy',
      tool: 'echo',
      arguments: { text: 'hé' },
      signal: new AbortController().signal,
      onProgress: () => {},
      ...change,
    });
  return {
    identity,
    savedHubKeys,
    relays,
    relay,
    sockets,
    events,
    call,
    connect,
    unpair: () => {
      paired = null;
      relays.disconnect('rly_1');
    },
    has: (event: string) => events.some((entry) => entry.event === event),
  };
}

test('runs parallel calls, and gives each one its own result and progress', async (t) => {
  const { relays, call } = await setup(t, {
    callTool: async ({ arguments: { n }, onProgress }) => {
      for (let i = 0; i < 5; i++) {
        onProgress({ progress: i });
        await sleep(Math.random() * 5);
      }
      return text(`r${n}`);
    },
  });
  await waitFor(() => relays.isOnline('rly_1'));
  assert.deepEqual(relays.mcps('rly_1'), mcps);
  await Promise.all(
    Array.from({ length: 50 }, async (_, n) => {
      const progress: number[] = [];
      assert.deepEqual(await call({ arguments: { n }, onProgress: (p) => progress.push(p.progress) }), text(`r${n}`));
      assert.deepEqual(progress, [0, 1, 2, 3, 4]);
    }),
  );
});

test('refuses a Relay with a wrong key, and a Relay that is not paired', async (t) => {
  for (const pairedKey of [(await createKeyPair()).publicKey, null]) {
    const { relays, has, call } = await setup(t, { pairedKey });
    await waitFor(() => has('relay_refused'));
    assert.equal(relays.isOnline('rly_1'), false);
    await assert.rejects(call(), code('relay_offline'));
  }
});

test('the Relay refuses a Hub with a wrong key, and never sends its MCP list', async (t) => {
  const { relays, has } = await setup(t, { trustedHubKey: (await createKeyPair()).publicKey });
  await waitFor(() => has('hub_authentication_failed'));
  assert.equal(relays.isOnline('rly_1'), false);
});

test('an address that cannot be reached is not logged as a failed login', async (t) => {
  const events: Record<string, any>[] = [];
  const keyPair = await createKeyPair();
  const relay = new HubConnection({
    url: 'ws://127.0.0.1:1',
    relayId: 'rly_1',
    keyPair,
    hubPublicKey: keyPair.publicKey,
    onHubKeyChange: async () => {},
    mcps: () => mcps,
    managementLevel: (): 'off' => 'off',
    manage: async () => ({ status: 'refused' as const, code: 'not_allowed' as const }),
    callTool: async () => text(''),
    logger: pino(
      { serializers: { error: pino.stdSerializers.err } },
      { write: (line) => events.push(JSON.parse(line)) },
    ),
  });
  t.after(() => relay.close());
  relay.start();
  await waitFor(() => events.filter(({ event }) => event === 'hub_disconnected').length === 2);
  assert.deepEqual([...new Set(events.map(({ event }) => event))], ['hub_connection_error', 'hub_disconnected']);
  assert.equal(events[0]!.error.code, 'ECONNREFUSED');
});

test('a cancelled call stops on the Relay', async (t) => {
  let stopped = false;
  const { relays, call } = await setup(t, {
    callTool: ({ signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => {
          stopped = true;
          reject(new CallError('cancelled', 'stopped'));
        }),
      ),
  });
  await waitFor(() => relays.isOnline('rly_1'));
  const controller = new AbortController();
  const result = call({ signal: controller.signal });
  setTimeout(() => controller.abort(), 30);
  await assert.rejects(result, code('cancelled'));
  await waitFor(() => stopped);
});

test('a lost connection ends open calls on both sides, and the Relay reconnects', async (t) => {
  let runs = 0;
  let stopped = 0;
  const { relays, sockets, call } = await setup(t, {
    callTool: ({ signal, arguments: { wait } }) => {
      runs++;
      return wait
        ? new Promise((_, reject) =>
            signal.addEventListener('abort', () => {
              stopped++;
              reject(new CallError('cancelled', 'stopped'));
            }),
          )
        : Promise.resolve(text('ok'));
    },
  });
  await waitFor(() => relays.isOnline('rly_1'));
  const lost = call({ arguments: { wait: true } });
  await waitFor(() => runs === 1);
  sockets[0]!.terminate();
  await assert.rejects(lost, code('connection_lost'));
  await waitFor(() => stopped === 1 && relays.isOnline('rly_1'));
  assert.deepEqual(await call(), text('ok'));
  assert.equal(runs, 2, 'the lost call was not repeated');
});

test('unpairing closes the connection at once, and the Relay cannot return', async (t) => {
  const { relays, unpair, events, call } = await setup(t);
  await waitFor(() => relays.isOnline('rly_1'));
  unpair();
  assert.equal(relays.isOnline('rly_1'), false);
  await assert.rejects(call(), code('relay_offline'));
  await waitFor(() => events.some((entry) => entry.event === 'relay_refused'));
});

test('a new connection of the same Relay replaces the old one', async (t) => {
  const { relays, relay, sockets, connect, call } = await setup(t);
  await waitFor(() => relays.isOnline('rly_1'));
  connect();
  await waitFor(() => sockets[0]!.readyState === sockets[0]!.CLOSED);
  relay.close();
  await waitFor(() => relays.isOnline('rly_1'));
  assert.deepEqual(await call(), text('hé'));
});

test('limits the size of messages and the number of open calls, and stays connected', async (t) => {
  const { relays, call, sockets } = await setup(t, {
    callTool: async ({ arguments: { bytes, wait } }) => {
      if (wait) {
        await sleep(200);
      }
      return text('x'.repeat(Number(bytes ?? 1)));
    },
  });
  await waitFor(() => relays.isOnline('rly_1'));
  await assert.rejects(call({ arguments: { bytes: MAX_MESSAGE_BYTES } }), code('message_too_large'));
  await assert.rejects(call({ arguments: { text: 'x'.repeat(MAX_MESSAGE_BYTES) } }), code('message_too_large'));
  const open = Array.from({ length: MAX_OPEN_CALLS }, () => call({ arguments: { wait: true } }));
  await assert.rejects(call(), code('too_many_calls'));
  await Promise.all(open);
  assert.equal(sockets.length, 1);
});

/** Checks that the Relay logs safe error facts and leaves the wire response unchanged. */
test('a management answer that is too large closes the connection and does not stop the Relay', async (t) => {
  const { relays, has } = await setup(t, {
    manage: async () => ({
      status: 'done',
      configuration: {
        transport: 'http',
        headerNames: ['x'.repeat(17 * 1024 * 1024)],
        envNames: [],
        revision: 'a'.repeat(64),
        hidden: true,
        entry: null,
        secretNames: [],
      },
    }),
  });
  await waitFor(() => relays.isOnline('rly_1'));
  await assert.rejects(
    relays.manage('rly_1', 'req-large', { action: 'remove', name: 'dummy', expectedRevision: 'a'.repeat(64) }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'relay_change_unknown',
  );
  assert.ok(has('hub_management_failed'));
  await waitFor(() => relays.isOnline('rly_1'));
});

test('refuses more waiting management operations than the limit, and accepts them again afterwards', async (t) => {
  let release = (): void => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = 0;
  const { relays, sockets, has } = await setup(t, {
    manage: async () => {
      started++;
      await released;
      return { status: 'done', configuration: null };
    },
  });
  await waitFor(() => relays.isOnline('rly_1'));
  const operation = { action: 'read', name: 'dummy' } as const;
  const waiting = Array.from({ length: 20 }, (_, index) => relays.manage('rly_1', `req-${index}`, operation));
  await waitFor(() => started === 20);
  // The Hub has the same limit, so this message goes directly to the Relay, as from a compromised Hub.
  sockets[0]?.send(JSON.stringify({ type: 'manage', id: 'extra', requestId: 'extra', change: '{}', proof: 'x' }));
  await waitFor(() => has('hub_management_too_many'));
  release();
  assert.equal((await Promise.all(waiting)).length, 20);
  assert.deepEqual(await relays.manage('rly_1', 'req-after', operation), { status: 'done', configuration: null });
});

test('reports HTTP status and network failure without logging the HTTP body or stdio cause text', async (t: TestContext): Promise<void> => {
  const connectionRefusedCode = 'ECONNREFUSED';
  const httpBody = 'fixture private response body';
  const stdioText = 'fixture private stdio text';
  const httpMessage = 'MCP connection is unavailable.';
  const cancelledMessage = 'MCP tool call was cancelled.';
  const { relays, call, events } = await setup(t, {
    callTool: async ({ arguments: args }: ToolCall): Promise<never> => {
      if (args.http) {
        throw new CallError('mcp_unavailable', httpMessage, {
          cause: new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, httpBody, {
            status: 503,
            body: httpBody,
          }),
        });
      }
      throw new CallError('cancelled', cancelledMessage, {
        cause: new Error(stdioText, {
          cause: Object.assign(new Error(stdioText), { code: connectionRefusedCode }),
        }),
      });
    },
  });
  await waitFor((): boolean => relays.isOnline('rly_1'));
  await assert.rejects(call({ arguments: { http: true } }), { code: 'mcp_unavailable', message: httpMessage });
  await assert.rejects(call(), { code: 'cancelled', message: cancelledMessage });
  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes(httpBody) || serialized.includes(stdioText), false);
  const failures = events.filter(({ event }: Record<string, unknown>): boolean => event === 'tool_call_failed');
  assert.ok(
    failures.every(
      ({ requestId, mcp, tool }: Record<string, unknown>): boolean =>
        requestId === 'req_1' && mcp === 'dummy' && tool === 'echo',
    ),
  );
  assert.match(JSON.stringify(failures), /SdkHttpError.*503/);
  assert.ok(JSON.stringify(failures).includes(connectionRefusedCode));
  assert.match(JSON.stringify(failures), /MCP connection is unavailable/);
  assert.match(JSON.stringify(failures), /MCP tool call was cancelled/);
});

/** Checks that unexpected failures expose real frames, not any line of the private message. */
test('an unexpected tool failure logs real stack frames without leaking multiline messages', async (t: TestContext): Promise<void> => {
  const privateMessage = 'fixture secret call failure';
  const fakeFrame = 'privateFakeFrame';
  const atLine = 'privateAtLine';
  const { relays, call, events } = await setup(t, {
    callTool: async (): Promise<never> => {
      throw new TypeError(`${privateMessage}\nat ${atLine}\n    at ${fakeFrame} (fixture.ts:1:2)`);
    },
  });
  await waitFor((): boolean => relays.isOnline('rly_1'));
  await assert.rejects(
    call(),
    (error: CallError): boolean => error.code === 'internal_error' && !error.message.includes(privateMessage),
  );
  const entry = events.find(({ event }: Record<string, unknown>): boolean => event === 'tool_call_failed');
  assert.equal(entry?.requestId, 'req_1');
  const serialized = JSON.stringify(entry);
  for (const part of [privateMessage, atLine, fakeFrame]) {
    assert.equal(serialized.includes(part), false);
  }
  assert.match(serialized, /TypeError/);
  assert.match(serialized, /at .*hub-connection\.test\.ts:\d+:\d+/);
});

test('the heartbeat ends a connection that no longer answers', async (t) => {
  const { relays, sockets } = await setup(t, { heartbeatIntervalMs: 40 });
  await waitFor(() => relays.isOnline('rly_1'));
  await sleep(150);
  assert.equal(sockets.length, 1, 'a healthy connection stays open');
  sockets[0]!.pause();
  await waitFor(() => sockets.length > 1 && relays.isOnline('rly_1'));
});

test('the Relay follows a planned change of the Hub key, and refuses one that is not signed', async (t) => {
  const { identity, savedHubKeys, relays, has } = await setup(t);
  await waitFor(() => relays.isOnline('rly_1'));
  const next = await createKeyPair();
  identity.keyChanges = [await signHubKeyChange(identity.keyPair, next.publicKey)];
  identity.keyPair = next;
  relays.disconnectAll();
  await waitFor(() => relays.isOnline('rly_1'));
  assert.deepEqual(savedHubKeys, [next.publicKey]);
  identity.keyPair = await createKeyPair();
  relays.disconnectAll();
  await waitFor(() => has('hub_authentication_failed'));
  assert.equal(relays.isOnline('rly_1'), false);
  assert.equal(savedHubKeys.length, 1);
});

test('after more key changes than the limit, only a Relay that missed too many must be paired again', async (t) => {
  const first = await createKeyPair();
  let current = first;
  let second: PublicKey | undefined;
  const keyChanges: HubKeyChange[] = [];
  for (let change = 0; change <= MAX_HUB_KEY_CHANGES; change++) {
    const next = await createKeyPair();
    keyChanges.push(await signHubKeyChange(current, next.publicKey));
    second ??= next.publicKey;
    current = next;
  }
  const hubIdentity: HubIdentity = { keyPair: current, keyChanges };

  const upToDate = await setup(t, { hubIdentity, trustedHubKey: current.publicKey });
  await waitFor(() => upToDate.has('hub_connected'));
  assert.deepEqual(upToDate.savedHubKeys, []);

  const missedLimit = await setup(t, { hubIdentity, trustedHubKey: second! });
  await waitFor(() => missedLimit.has('hub_connected'));
  assert.deepEqual(missedLimit.savedHubKeys, [current.publicKey]);

  const missedMore = await setup(t, { hubIdentity, trustedHubKey: first.publicKey });
  await waitFor(() => missedMore.has('hub_authentication_failed'));
  assert.equal(missedMore.has('hub_connected'), false);
  assert.deepEqual(missedMore.savedHubKeys, []);
  assert.equal(keyChanges.length, MAX_HUB_KEY_CHANGES + 1, 'the Hub keeps the full list');
});

test('completed retries leave no abort listeners and closing cancels the pending retry', async (t) => {
  const { relay, relays, sockets, events } = await setup(t);
  const connected = (): number => events.filter(({ event }) => event === 'hub_connected').length;
  const disconnected = (): number => events.filter(({ event }) => event === 'hub_disconnected').length;
  await waitFor(() => connected() === 1);
  const signals = new Set<AbortSignal>();
  const original = AbortSignal.prototype.addEventListener;
  t.mock.method(
    AbortSignal.prototype,
    'addEventListener',
    function (this: AbortSignal, ...args: Parameters<typeof original>): void {
      if (args[0] === 'abort' && new Error().stack?.includes('/hub-connection.ts:')) {
        signals.add(this);
      }
      original.apply(this, args);
    },
  );
  t.mock.method(Math, 'random', (): number => 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const starts = t.mock.method(relay, 'start');
  for (let attempt = 1; attempt <= 12; attempt++) {
    sockets.at(-1)!.terminate();
    await spinUntil(() => disconnected() === attempt);
    assert.equal(events.findLast(({ event }) => event === 'hub_disconnected')?.delayMs, 250, 'login resets the delay');
    t.mock.timers.tick(249);
    assert.equal(sockets.length, attempt);
    t.mock.timers.tick(1);
    await spinUntil(() => connected() === attempt + 1 && relays.isOnline('rly_1'));
    assert.equal(sockets.length, attempt + 1);
    assert.ok(relays.isOnline('rly_1'));
    assert.equal(
      [...signals].reduce((count, signal) => count + getEventListeners(signal, 'abort').length, 0),
      0,
    );
  }
  sockets.at(-1)!.terminate();
  await spinUntil(() => disconnected() === 13);
  relay.close();
  t.mock.timers.tick(30_000);
  assert.equal(sockets.length, 13);
  assert.equal(disconnected(), 13);
  assert.equal(starts.mock.callCount(), 12);
});

/** Lets the actual loopback handshake progress while reconnect timers use a controlled clock. */
async function spinUntil(check: () => boolean): Promise<void> {
  const deadline = performance.now() + 3_000;
  while (!check()) {
    assert.ok(performance.now() < deadline, 'Expected a socket lifecycle event');
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
