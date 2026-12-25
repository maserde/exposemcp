import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createKeyPair, keyThumbprint, RUNNER_PAIRING_PATH } from '@mcp-platform/shared';
import { pairWithRelay, readPairing } from './pairing.ts';

const [relayKey, otherKey] = [await createKeyPair(), await createKeyPair()];
const token = `host_${'a'.repeat(43)}.${await keyThumbprint(relayKey.publicKey)}`;

async function setup(t: TestContext, relayPublicKey: object, status = 200) {
  const dir = await mkdtemp(join(tmpdir(), 'pairing-'));
  const bodies: any[] = [];
  const server = createServer(async (request, response) => {
    assert.equal(request.url, RUNNER_PAIRING_PATH);
    bodies.push(JSON.parse((await request.toArray()).join('')));
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ runnerId: 'run_1', relayPublicKey }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true });
  });
  return { file: join(dir, 'runner.json'), port: (server.address() as AddressInfo).port, bodies };
}

test('saves the pairing, and never sends the private key', async (t) => {
  const { file, port, bodies } = await setup(t, relayKey.publicKey);
  const pairing = await pairWithRelay(file, port, token);
  assert.deepEqual(await readPairing(file), pairing);
  assert.deepEqual(bodies, [{ token, publicKey: pairing.keyPair.publicKey }]);
});

test('refuses a program that is not the Relay, and a refused or wrong token', async (t) => {
  const falseRelay = await setup(t, otherKey.publicKey);
  await assert.rejects(pairWithRelay(falseRelay.file, falseRelay.port, token), /is not your Relay/);
  const refused = await setup(t, relayKey.publicKey, 401);
  await assert.rejects(pairWithRelay(refused.file, refused.port, token), /refused the token/);
  await assert.rejects(pairWithRelay(refused.file, refused.port, 'pair_wrong'), /not a pairing token/);
  assert.equal(await readPairing(refused.file), null);
  assert.equal(await readPairing(falseRelay.file), null);
});
