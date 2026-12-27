import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type TestContext, test } from 'node:test';
import { waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import {
  advertiseEncryptionKey,
  authenticatedSchema,
  challengeSchema,
  createEncryptionKey,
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
  const reports: string[] = [];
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
    onMcps: (_id, mcps) => reports.push(...mcps.map(({ name }) => name)),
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
    relayKey,
    reports,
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

test('ignores a late answer to a read, and signs for the active socket', async (t) => {
  const { connections, socket, messages, relayId, hubNonce, relayNonce, keyPair } = await connect(t, {
    timeoutMs: 100,
  });
  await assert.rejects(connections.manage(relayId, 'read-1', read), { status: 503, code: 'relay_offline' });
  const first = messages[0];
  assert.equal(first?.type, 'manage');
  await verifyManageProof(first.proof, keyPair.publicKey, { ...first, relayId, hubNonce, relayNonce });
  assert.deepEqual(JSON.parse(first.change), read);
  sendMessage(socket, { type: 'managed', id: first.id, result: { status: 'done', configuration: null } });
  const again = connections.manage(relayId, 'change-1', add);
  await waitFor(() => messages.length === 2);
  assert.equal(messages[1]?.type, 'manage');
  sendMessage(socket, { type: 'managed', id: messages[1].id, result: { status: 'refused', code: 'newer_code' } });
  assert.deepEqual(await again, { status: 'refused', code: 'failed' });
  assert.ok(connections.isOnline(relayId));
});

test('ends the connection after an unanswered change, so the Relay cannot start it later', async (t) => {
  const { connections, socket, relayId } = await connect(t, { timeoutMs: 100 });
  const closed = once(socket, 'close');
  await assert.rejects(connections.manage(relayId, 'change-1', add), { status: 502, code: 'relay_change_unknown' });
  await closed;
  await waitFor(() => !connections.isOnline(relayId));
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

test('verifies key reports without reordering fast inventories or stopping a legacy Relay', async (t) => {
  const { relayKey, relayId, hubNonce, relayNonce, socket, connections, reports, logs } = await connect(t, {
    old: true,
  });
  assert.equal(connections.encryptionKey(relayId), null);
  const key = await createEncryptionKey();
  const other = await createEncryptionKey();
  const advertisement = await advertiseEncryptionKey(relayKey, { relayId, hubNonce, relayNonce }, key.publicKey);
  const wrong = await advertiseEncryptionKey(
    relayKey,
    { relayId, hubNonce: 'other-connection', relayNonce },
    key.publicKey,
  );
  const inventory = (name: string) => [{ name, status: 'online', protocolVersion: null, tools: [] }];
  sendMessage(socket, { type: 'mcps', mcps: inventory('first'), encryptionKey: advertisement, managementLevel: 'url' });
  sendMessage(socket, {
    type: 'mcps',
    mcps: inventory('second'),
    encryptionKey: { ...advertisement, publicKey: other.publicKey },
    managementLevel: 'url',
  });
  sendMessage(socket, { type: 'mcps', mcps: inventory('third'), encryptionKey: wrong, managementLevel: 'url' });
  await waitFor(() => reports.length === 3);
  assert.deepEqual(reports, ['first', 'second', 'third']);
  assert.deepEqual(
    connections.mcps(relayId).map(({ name }) => name),
    ['third'],
  );
  assert.equal(connections.encryptionKey(relayId), null);
  assert.equal(logs.filter(({ event }) => event === 'relay_encryption_key_invalid').length, 2);
  sendMessage(socket, {
    type: 'mcps',
    mcps: inventory('fourth'),
    encryptionKey: advertisement,
    managementLevel: 'url',
  });
  await waitFor(() => reports.length === 4);
  assert.deepEqual(connections.encryptionKey(relayId), key.publicKey);
});
