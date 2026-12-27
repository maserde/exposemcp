import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  createKeyPair,
  managedUrlEntrySchema,
  relayMessageSchema,
  signManageProof,
  signProof,
  verifyManageProof,
} from './index.ts';

const address = 'https://example.invalid/mcp';
const reference = '$' + '{TEST_VALUE}';

for (const type of ['http', 'sse'] as const) {
  test(`accepts a managed ${type} entry and rejects unsafe settings without echoing them`, () => {
    const valid = { url: address, type, headers: { 'X-Info': 'ok' } };
    assert.deepEqual(managedUrlEntrySchema.parse(valid), valid);
    const templated = {
      ...valid,
      url: `${address}?token=${reference}`,
      headers: { Authorization: `Bearer ${reference}` },
    };
    assert.deepEqual(managedUrlEntrySchema.parse(templated), templated);
    const invalid = [
      { url: 'file:///tmp/test' },
      { url: 'https://user:password@example.invalid/mcp' },
      { url: `https://${reference}.invalid/mcp` },
      { url: `https://example.invalid:${reference}/mcp` },
      { url: address + 'x'.repeat(2048) },
      { headers: { 'Bad Name': 'valid' } },
      { headers: { Good: 'private-marker\r\n' } },
      { headers: { Good: 'x'.repeat(4097) } },
      { headers: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`X-Foo-${i}`, 'x'])) },
      { headers: { AUTHORIZATION: 'private-marker' } },
      { headers: { 'Proxy-authorization': 'private-marker' } },
      { headers: { COOKIE: 'private-marker' } },
      { headers: { 'X-api-Key': 'private-marker' } },
      { vars: {} },
    ];
    for (const input of invalid) {
      const result = managedUrlEntrySchema.safeParse({ ...valid, ...input });
      assert.equal(result.success, false, JSON.stringify(input).slice(0, 80));
      assert.doesNotMatch(JSON.stringify(result), /private-marker|user:password/);
    }
  });
}

test('proofs bind the exact operation, connection, recipient, purpose and request identifiers', async () => {
  const key = await createKeyPair();
  const subject = {
    change: '{"action":"read","name":"demo"}',
    relayId: 'rly_a',
    hubNonce: 'hub-a',
    relayNonce: 'relay-a',
    requestId: 'http-a',
    id: 'op-a',
  };
  const proof = await signManageProof(key, subject);
  await verifyManageProof(proof, key.publicKey, subject);
  for (const change of [
    { relayId: 'rly_b' },
    { change: `${subject.change} ` },
    { hubNonce: 'hub-b' },
    { relayNonce: 'relay-b' },
    { id: 'op-b' },
    { requestId: 'http-b' },
  ]) {
    await assert.rejects(verifyManageProof(proof, key.publicKey, { ...subject, ...change }));
  }
  const wrongPurpose = await signProof(key, {
    issuer: 'hub',
    audience: subject.relayId,
    purpose: 'hub_connect',
    hubNonce: subject.hubNonce,
    relayNonce: subject.relayNonce,
    id: subject.id,
    requestId: subject.requestId,
    changeSha256: createHash('sha256').update(subject.change).digest('hex'),
  });
  await assert.rejects(verifyManageProof(wrongPurpose, key.publicKey, subject));
});

test('a newer Relay refusal becomes failed', () => {
  assert.deepEqual(
    relayMessageSchema.parse({ type: 'managed', id: 'req', result: { status: 'refused', code: 'future' } }),
    {
      type: 'managed',
      id: 'req',
      result: { status: 'refused', code: 'failed' },
    },
  );
});
