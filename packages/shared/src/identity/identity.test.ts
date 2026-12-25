import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UnsecuredJWT } from 'jose';
import { followHubKeyChanges, signHubKeyChange } from './hub-key-change.ts';
import { createKeyPair, publicKeySchema } from './key-pair.ts';
import { createNonce, type ProofSubject, signProof, verifyProof } from './proof.ts';

const subject = (): ProofSubject => ({
  issuer: 'rly_1',
  audience: 'hub',
  purpose: 'relay_connect',
  hubNonce: createNonce(),
  relayNonce: createNonce(),
});

test('accepts a proof only for exactly the same subject and key', async () => {
  const [keyPair, otherKeyPair, expected] = [await createKeyPair(), await createKeyPair(), subject()];
  const proof = await signProof(keyPair, expected);
  await verifyProof(proof, keyPair.publicKey, expected);
  await assert.rejects(verifyProof(proof, otherKeyPair.publicKey, expected), /signature/);
  for (const change of [
    { issuer: 'rly_2' },
    { audience: 'rly_1' },
    { purpose: 'hub_connect' as const },
    { hubNonce: createNonce() },
    { relayNonce: createNonce() },
  ]) {
    await assert.rejects(
      verifyProof(proof, keyPair.publicKey, { ...expected, ...change } as ProofSubject),
      Error,
      JSON.stringify(Object.keys(change)),
    );
  }
});

test('refuses a proof without a signature', async () => {
  const { publicKey } = await createKeyPair();
  const { issuer, audience, ...claims } = subject();
  const unsigned = new UnsecuredJWT(claims)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime('30s')
    .encode();
  await assert.rejects(verifyProof(unsigned, publicKey, { issuer, audience, ...claims }));
});

test('a public key with a private part is refused', async () => {
  const { privateKey } = await createKeyPair();
  assert.equal(publicKeySchema.safeParse(privateKey).success, false);
});

test('follows planned Hub key changes from any older key, but not changes that another key signed', async () => {
  const [first, second, third, thief] = await Promise.all([
    createKeyPair(),
    createKeyPair(),
    createKeyPair(),
    createKeyPair(),
  ]);
  const changes = [await signHubKeyChange(first, second.publicKey), await signHubKeyChange(second, third.publicKey)];
  for (const { publicKey } of [first, second, third]) {
    assert.deepEqual(await followHubKeyChanges(publicKey, changes), third.publicKey);
  }
  assert.deepEqual(
    await followHubKeyChanges(first.publicKey, [await signHubKeyChange(thief, thief.publicKey)]),
    first.publicKey,
  );
  assert.deepEqual(
    await followHubKeyChanges(first.publicKey, [{ ...changes[0]!, publicKey: thief.publicKey }]),
    first.publicKey,
  );
});
