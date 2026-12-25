import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createKeyPair, HUB_IDENTITY, type KeyPair, type PublicKey, signProof } from '@mcp-platform/shared';
import pino from 'pino';
import { createHub } from '../hub.ts';
import { hubPaths } from '../paths.ts';

const logger = pino({ level: 'silent' });

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'hub-'));
  const paths = hubPaths(dir);
  let hub = await createHub({ paths, logger, test: { key: undefined, relay: undefined, mcp: undefined } });
  t.after(async () => {
    await hub.close();
    await rm(dir, { recursive: true });
  });
  const send = async (
    server: 'ownerServer' | 'publicServer',
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
  ) => {
    const response = await hub[server].inject({ method, url, payload });
    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  };
  const owner = send.bind(null, 'ownerServer');
  const relay = send.bind(null, 'publicServer');
  return {
    owner,
    relay,
    paths,
    restart: async () => {
      await hub.close();
      hub = await createHub({ paths, logger, test: { key: undefined, relay: undefined, mcp: undefined } });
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
  assert.deepEqual(Object.keys(items[0]), ['id', 'name', 'status', 'pairedAt', 'createdAt', 'updatedAt']);
  assert.deepEqual([items[0].name, items[0].status, typeof items[0].pairedAt], ['home', 'offline', 'string']);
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
    assert.equal((await relay(method, url, method === 'POST' ? {} : undefined)).status, 404, `${method} ${url}`);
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
  await assert.rejects(
    createHub({ paths, logger, test: { key: undefined, relay: undefined, mcp: undefined } }),
    /hub identity create/,
  );
});
