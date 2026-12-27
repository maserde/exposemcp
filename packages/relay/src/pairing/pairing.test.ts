import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createKeyPair, replacePrivateFile } from '@exposemcp/shared';
import { readPairing, saveHubKey, saveManagementLevel } from './pairing.ts';

test('turning management off is never lost when the Hub key changes at the same moment', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pairing-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'relay.json');
  const [keyPair, oldHub, newHub] = await Promise.all([createKeyPair(), createKeyPair(), createKeyPair()]);
  const pairing = { hubUrl: 'https://hub.example.com', relayId: 'rly_1', keyPair, hubPublicKey: oldHub.publicKey };
  for (let round = 0; round < 50; round++) {
    await replacePrivateFile(file, { ...pairing, managementLevel: 'all' });
    await Promise.all([saveHubKey(file, newHub.publicKey), saveManagementLevel(file, 'off')]);
    const saved = await readPairing(file);
    assert.equal(saved?.managementLevel, 'off');
    assert.deepEqual(saved?.hubPublicKey, newHub.publicKey);
  }
});
