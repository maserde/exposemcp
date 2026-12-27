import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type TestContext, test } from 'node:test';
import { waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import {
  authenticatedSchema,
  challengeSchema,
  createKeyPair,
  createNonce,
  type HubMessage,
  hubMessageSchema,
  receiveMessage,
  sendMessage,
  signProof,
  verifyManageProof,
} from '@exposemcp/shared';
import pino from 'pino';
import { WebSocket, WebSocketServer } from 'ws';
import { RelayConnections } from './relay-connections.ts';

const read = { action: 'read', name: 'example' } as const;
const add = { action: 'add', name: 'example', entry: { url: 'https://example.invalid/mcp' } } as const;

/** Connects a small protocol peer so the Hub can be tested without a Relay configuration. */
async function connect(t: TestContext, options: { old?: boolean; timeoutMs?: number } = {}) {
  const keyPair = await createKeyPair();
  const relayKey = await createKeyPair();
  const relayId = 'rly_test';
  const logs: Record<string, unknown>[] = [];
  let failure: Error | undefined;
  const connections = new RelayConnections({
    identity: () => {
      if (failure) {
        throw failure;
      }
      return { keyPair, keyChanges: [] };
    },
    findPublicKey: async () => relayKey.publicKey,
    logger: pino({}, { write: (line: string) => logs.push(JSON.parse(line)) }),
    managementTimeoutMs: options.timeoutMs ?? 1000,
  });
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => {
    connections.close();
    server.close();
  });
  server.on('connection', (socket) => void connections.accept(socket));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
  t.after(() => socket.terminate());
  const { nonce: hubNonce } = await receiveMessage(socket, challengeSchema, 2000);
  const relayNonce = createNonce();
  const proof = await signProof(relayKey, {
    issuer: relayId,
    audience: 'hub',
    purpose: 'relay_connect',
    hubNonce,
    relayNonce,
  });
  const reply = receiveMessage(socket, authenticatedSchema, 2000);
  sendMessage(socket, { type: 'authenticate', protocolVersion: 1, relayId, nonce: relayNonce, proof });
  await reply;
  const messages: HubMessage[] = [];
  socket.on('message', (data) => messages.push(hubMessageSchema.parse(JSON.parse(data.toString()))));
  sendMessage(socket, { type: 'mcps', mcps: [], ...(options.old ? {} : { managementLevel: 'url' }) });
  await waitFor(() => connections.isOnline(relayId));
  return {
    socket,
    messages,
    connections,
    relayId,
    hubNonce,
    relayNonce,
    keyPair,
    logs,
    failSigning: (error: Error): void => {
      failure = error;
    },
  };
}

test('does not send management messages to old Relays', async (t) => {
  const { connections, socket, messages, relayId } = await connect(t, { old: true });
  await assert.rejects(connections.manage(relayId, 'request', add), {
    status: 409,
    code: 'relay_management_not_supported',
  });
  assert.equal(socket.readyState, socket.OPEN);
  assert.deepEqual(messages, []);
});

test('times out changes and reads, ignores late answers, and signs for the active socket', async (t) => {
  const { connections, socket, messages, relayId, hubNonce, relayNonce, keyPair } = await connect(t, {
    timeoutMs: 100,
  });
  const pending = connections.manage(relayId, 'change-1', add);
  await assert.rejects(pending, { status: 502, code: 'relay_change_unknown' });
  assert.equal(messages.length, 1);
  const first = messages[0];
  assert.equal(first?.type, 'manage');
  await verifyManageProof(first.proof, keyPair.publicKey, { ...first, relayId, hubNonce, relayNonce });
  assert.deepEqual(JSON.parse(first.change), add);
  sendMessage(socket, { type: 'managed', id: first.id, result: { status: 'done', configuration: null } });
  await assert.rejects(connections.manage(relayId, 'read-1', read), { status: 503, code: 'relay_offline' });
  const again = connections.manage(relayId, 'change-2', add);
  await waitFor(() => messages.length === 3);
  assert.equal(messages[2]?.type, 'manage');
  sendMessage(socket, { type: 'managed', id: messages[2].id, result: { status: 'refused', code: 'newer_code' } });
  assert.deepEqual(await again, { status: 'refused', code: 'failed' });
});

for (const close of ['socket', 'disconnect'] as const) {
  test(`settles all pending operations on ${close} close`, async (t) => {
    const { connections, messages, socket, relayId } = await connect(t);
    const checks = Promise.all([
      assert.rejects(connections.manage(relayId, 'write-1', add), { status: 502, code: 'relay_change_unknown' }),
      assert.rejects(connections.manage(relayId, 'read-1', read), { status: 503, code: 'relay_offline' }),
    ]);
    await waitFor(() => messages.length === 2);
    if (close === 'socket') {
      socket.terminate();
    } else {
      connections.disconnect(relayId);
    }
    await checks;
    await assert.rejects(connections.manage(relayId, 'new-request', add), { status: 503, code: 'relay_offline' });
  });
}

test('bounds management to twenty pending operations per Relay', async (t) => {
  const { connections, messages, relayId } = await connect(t);
  const checks = Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      assert.rejects(connections.manage(relayId, `pending-${index}`, add), { code: 'relay_change_unknown' }),
    ),
  );
  await assert.rejects(connections.manage(relayId, 'over-limit', add), { status: 503, code: 'relay_offline' });
  await waitFor(() => messages.length === 20);
  connections.disconnect(relayId);
  await checks;
});

test('logs sent, result, and signing failures without logging the operation text', async (t) => {
  const { connections, messages, socket, relayId, logs, failSigning } = await connect(t);
  const ok = connections.manage(relayId, 'sent-request', add);
  await waitFor(() => messages.length === 1);
  sendMessage(socket, { type: 'managed', id: messages[0]?.id, result: { status: 'refused', code: 'name_taken' } });
  await ok;
  failSigning(Object.assign(new TypeError('never-log-this-value'), { code: 'ERR_TEST_SIGNING' }));
  await assert.rejects(connections.manage(relayId, 'failed-request', add), { code: 'relay_offline' });
  const flow = logs.filter(({ requestId }) => requestId === 'sent-request' || requestId === 'failed-request');
  assert.deepEqual(
    flow.map(({ event, requestId, result }) => [event, requestId, result]),
    [
      ['relay_management_sent', 'sent-request', undefined],
      ['relay_management_result', 'sent-request', 'name_taken'],
      ['relay_management_send_failed', 'failed-request', undefined],
      ['relay_management_result', 'failed-request', 'unavailable'],
    ],
  );
  assert.deepEqual(flow[2]?.error, { type: 'TypeError', code: 'ERR_TEST_SIGNING' });
  assert.ok(flow.every((line) => line.relayId === relayId && line.mcp === 'example' && line.action === 'add'));
  assert.doesNotMatch(JSON.stringify(flow), /example\.invalid|never-log-this-value/);
});
