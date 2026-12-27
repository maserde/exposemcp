import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { promisify } from 'node:util';
import { createHub } from '@exposemcp/hub/hub.ts';
import type { HubPaths } from '@exposemcp/hub/paths.ts';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { readTestAudit } from '@exposemcp/hub/testing/read-test-audit.ts';
import { waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import {
  authenticatedSchema,
  challengeSchema,
  createKeyPair,
  createNonce,
  HUB_IDENTITY,
  type KeyPair,
  type PublicKey,
  receiveMessage,
  signProof,
} from '@exposemcp/shared';
import pino from 'pino';
import { WebSocket } from 'ws';

interface RelayApiResponse {
  status: number;
  body: any;
}
type RelayRequest = (
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
) => Promise<RelayApiResponse>;
interface PairingTokenFixture {
  id: string;
  token: string;
}
interface RelayServiceFixture {
  startServers: () => Promise<string>;
  owner: RelayRequest;
  relay: RelayRequest;
  paths: HubPaths;
  restart: () => Promise<void>;
  createToken: (name?: string) => Promise<PairingTokenFixture>;
  changeKey: (id: string, signer: KeyPair, publicKey: PublicKey) => Promise<RelayApiResponse>;
}

const logger = pino({ level: 'silent' });

async function setup(t: TestContext, testLogger: typeof logger = logger): Promise<RelayServiceFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'hub-'));
  const paths = hubPaths(dir);
  await mkdir(paths.logs);
  let hub = await createHub({ paths, logger: testLogger });
  t.after(async () => {
    await hub.close();
    await rm(dir, { recursive: true });
  });
  const send = async (
    server: 'ownerServer' | 'publicServer',
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
  ): Promise<RelayApiResponse> => {
    const response = await hub[server].inject({ method, url, ...(payload && { payload }) });
    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  };
  const owner = send.bind(null, 'ownerServer');
  const relay = send.bind(null, 'publicServer');
  return {
    startServers: async (): Promise<string> => {
      await hub.ownerServer.listen({ path: paths.ownerSocket });
      await hub.publicServer.listen({ host: '127.0.0.1', port: 0 });
      return `ws://127.0.0.1:${(hub.publicServer.server.address() as AddressInfo).port}/api/v1/relay-connection`;
    },
    owner,
    relay,
    paths,
    restart: async () => {
      await hub.close();
      hub = await createHub({ paths, logger: testLogger });
    },
    createToken: async (name = 'home') => {
      const {
        body: { id },
      } = await owner('POST', '/api/v1/relays', { name });
      return { id, ...(await owner('POST', `/api/v1/relays/${id}/pairing-tokens`)).body } as {
        id: string;
        token: string;
      };
    },
    changeKey: async (id: string, signer: KeyPair, publicKey: PublicKey) =>
      relay('PUT', `/api/v1/relays/${id}/public-key`, {
        publicKey,
        proof: await signProof(signer, {
          issuer: id,
          audience: HUB_IDENTITY,
          purpose: 'change_key',
          newKey: publicKey.x,
        }),
      }),
  };
}

test('pairs a Relay once with a one-time token', async (t) => {
  const { owner, relay, createToken } = await setup(t);
  const { id, token } = await createToken();
  const { publicKey } = await createKeyPair();
  const paired = await relay('POST', '/api/v1/pairings', { token, publicKey });
  assert.equal(paired.status, 201);
  assert.equal(paired.body.relayId, id);
  assert.deepEqual(Object.keys(paired.body.hubPublicKey).sort(), ['crv', 'kty', 'x']);
  const again = await relay('POST', '/api/v1/pairings', { token, publicKey });
  assert.deepEqual([again.status, again.body.code], [401, 'pairing_token_invalid']);
  const { items } = (await owner('GET', '/api/v1/relays')).body;
  assert.deepEqual(Object.keys(items[0]), [
    'id',
    'name',
    'status',
    'managementLevel',
    'encryptionKey',
    'pairedAt',
    'createdAt',
    'updatedAt',
  ]);
  assert.equal(items[0].encryptionKey, null);
  assert.deepEqual([items[0].name, items[0].status, typeof items[0].pairedAt], ['home', 'offline', 'string']);
});

test('reports live management levels in both Relay APIs and the CLI', async (t) => {
  const events: Record<string, unknown>[] = [];
  const { startServers, owner, relay, paths, createToken } = await setup(
    t,
    pino({}, { write: (line: string) => void events.push(JSON.parse(line)) }),
  );
  const { id, token } = await createToken();
  const keyPair = await createKeyPair();
  assert.equal((await relay('POST', '/api/v1/pairings', { token, publicKey: keyPair.publicKey })).status, 201);
  const url = `/api/v1/relays/${id}`;
  const cli = new URL('../../cli/main.ts', import.meta.url).pathname;
  const check = async (status: string, level: string | null): Promise<void> => {
    const detail = await owner('GET', url);
    const list = await owner('GET', '/api/v1/relays');
    assert.equal(detail.status, 200);
    assert.equal(list.status, 200);
    assert.deepEqual([detail.body.status, detail.body.managementLevel], [status, level]);
    assert.deepEqual(list.body.items, [detail.body]);
    const { stdout } = await promisify(execFile)(process.execPath, [cli, 'relays', 'list'], {
      env: { ...process.env, DATA_DIR: dirname(paths.database) },
    });
    assert.deepEqual(stdout.trim().split('\t'), ['home', status, 'paired', `management: ${level ?? 'unknown'}`, id]);
  };
  const socket = new WebSocket(await startServers());
  t.after(() => socket.terminate());
  const { nonce: hubNonce, protocolVersion } = await receiveMessage(socket, challengeSchema, 5_000);
  assert.equal(protocolVersion, 1);
  const relayNonce = createNonce();
  const proof = await signProof(keyPair, {
    issuer: id,
    audience: HUB_IDENTITY,
    purpose: 'relay_connect',
    hubNonce,
    relayNonce,
  });
  const authenticated = receiveMessage(socket, authenticatedSchema, 5_000);
  socket.send(JSON.stringify({ type: 'authenticate', protocolVersion, relayId: id, nonce: relayNonce, proof }));
  await authenticated;

  socket.send(JSON.stringify({ type: 'mcps', mcps: [] }));
  await waitFor(async () => (await owner('GET', url)).body.status === 'online');
  await check('online', null);
  assert.deepEqual(
    events.filter(({ event }) => event === 'relay_connected').map(({ managementLevel }) => managementLevel),
    [null],
  );
  const changed = (): object[] =>
    events
      .filter(({ event }) => event === 'relay_management_level_changed')
      .map(({ relayId, managementLevel }) => ({ relayId, managementLevel }));
  for (const managementLevel of ['off', 'url', 'all']) {
    const message = JSON.stringify({ type: 'mcps', mcps: [], managementLevel });
    socket.send(message);
    socket.send(message);
    await waitFor(async () => (await owner('GET', url)).body.managementLevel === managementLevel);
    await check('online', managementLevel);
  }
  socket.send(JSON.stringify({ type: 'mcps', mcps: [] }));
  await waitFor(async () => (await owner('GET', url)).body.managementLevel === null);
  assert.deepEqual(
    changed(),
    ['off', 'url', 'all', null].map((managementLevel) => ({ relayId: id, managementLevel })),
  );
  socket.send(JSON.stringify({ type: 'mcps', mcps: [], managementLevel: 'url' }));
  await waitFor(async () => (await owner('GET', url)).body.managementLevel === 'url');
  const closed = once(socket, 'close');
  socket.close();
  await closed;
  await waitFor(async () => (await owner('GET', url)).body.status === 'offline');
  await check('offline', null);
});

test('changes the key of a Relay only when the current key signs it', async (t) => {
  const { relay, createToken, changeKey } = await setup(t);
  const { id, token } = await createToken();
  const [first, second, thief] = await Promise.all([createKeyPair(), createKeyPair(), createKeyPair()]);
  assert.equal((await changeKey(id, first, second.publicKey)).status, 403, 'not paired yet');
  await relay('POST', '/api/v1/pairings', { token, publicKey: first.publicKey });
  assert.equal((await changeKey(id, thief, thief.publicKey)).status, 403);
  assert.equal((await changeKey(id, first, second.publicKey)).status, 204);
  assert.equal((await changeKey(id, first, second.publicKey)).status, 204, 'the Relay may repeat the request');
  assert.equal((await changeKey(id, first, thief.publicKey)).status, 403, 'the old key no longer works');
});

test('the routes of the owner are not reachable from the internet', async (t) => {
  const { relay, createToken } = await setup(t);
  const { id } = await createToken();
  for (const [method, url] of [
    ['GET', '/api/v1/relays'],
    ['POST', '/api/v1/relays'],
    ['DELETE', `/api/v1/relays/${id}`],
    ['POST', `/api/v1/relays/${id}/pairing-tokens`],
    ['POST', '/api/v1/hub-key-changes'],
    ['GET', '/api/v1/mcps'],
  ] as const) {
    assert.equal((await relay(method, url, method === 'POST' ? {} : undefined)).status, 401, `${method} ${url}`);
  }
});

test('reports invalid input, a taken name and an unknown Relay', async (t) => {
  const { owner, relay, createToken } = await setup(t);
  await createToken('home');
  const invalid = await owner('POST', '/api/v1/relays', { name: 'Not OK' });
  assert.deepEqual(
    [invalid.status, invalid.body.code, invalid.body.errors[0].field],
    [422, 'validation_failed', 'name'],
  );
  assert.equal((await owner('POST', '/api/v1/relays', { name: 'home' })).body.code, 'relay_name_taken');
  assert.equal((await owner('DELETE', '/api/v1/relays/rly_x')).body.code, 'relay_not_found');
  const { privateKey } = await createKeyPair();
  assert.equal(
    (await relay('POST', '/api/v1/pairings', { token: 'x', publicKey: privateKey })).status,
    422,
    'a private key is refused',
  );
});

test('keeps its key after a restart, and does not start when the key is lost', async (t) => {
  const { relay, createToken, restart, paths } = await setup(t);
  const { token } = await createToken();
  const { hubPublicKey } = (
    await relay('POST', '/api/v1/pairings', { token, publicKey: (await createKeyPair()).publicKey })
  ).body;
  await restart();
  const { token: second } = await createToken('second');
  assert.deepEqual(
    (await relay('POST', '/api/v1/pairings', { token: second, publicKey: (await createKeyPair()).publicKey })).body
      .hubPublicKey,
    hubPublicKey,
  );
  await rm(paths.identity);
  await assert.rejects(createHub({ paths, logger }), /hub identity create/);
});

test('a saved public Relay key change is audited once and visible in Loki and hub logs', async (t) => {
  const { owner, relay, paths, createToken, changeKey } = await setup(t);
  const { id, token } = await createToken();
  const [first, next, refused] = await Promise.all([createKeyPair(), createKeyPair(), createKeyPair()]);
  const delivered: Record<string, unknown>[] = [];
  const loki = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) {
      text += chunk;
    }
    for (const { values } of JSON.parse(text).streams) {
      delivered.push(...values.map(([, line]: [string, string]) => JSON.parse(line)));
    }
    response.writeHead(204).end();
  }).listen(0, '127.0.0.1');
  t.after(() => loki.close());
  await once(loki, 'listening');
  const url = `http://127.0.0.1:${(loki.address() as AddressInfo).port}`;
  assert.equal((await owner('PUT', '/api/v1/integrations/loki', { url })).status, 200);
  assert.equal((await relay('POST', '/api/v1/pairings', { token, publicKey: first.publicKey })).status, 201);
  assert.equal((await changeKey(id, refused, next.publicKey)).status, 403);
  assert.equal((await changeKey(id, first, next.publicKey)).status, 204);
  assert.equal((await changeKey(id, first, next.publicKey)).status, 204);
  const logs = (await readTestAudit(paths.logs)).filter(({ event }) => event === 'relay_key_changed');
  assert.equal(logs.length, 1);
  const [entry] = logs;
  assert.deepEqual([entry?.actor, entry?.resourceId, entry?.details], ['relay', id, null]);
  assert.ok(entry?.requestId);
  assert.ok(
    [first, next, refused].every(
      ({ publicKey, privateKey }) =>
        !JSON.stringify(entry).includes(publicKey.x) && !JSON.stringify(entry).includes(privateKey.d),
    ),
  );
  await waitFor((): boolean =>
    delivered.some(
      ({ event, actor, resourceId, requestId }) =>
        event === 'relay_key_changed' && actor === 'relay' && resourceId === id && requestId === entry.requestId,
    ),
  );
  const cli = new URL('../../cli/main.ts', import.meta.url).pathname;
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'logs', '--request', entry.requestId], {
    env: { ...process.env, DATA_DIR: dirname(paths.database) },
  });
  assert.match(stdout, /relay_key_changed.*actor=relay/);
});
