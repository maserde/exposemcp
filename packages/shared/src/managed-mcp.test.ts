import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  createKeyPair,
  managedEntrySchema,
  managedUrlEntrySchema,
  mcpEntrySecretNames,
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
      { headers: { ['x'.repeat(257)]: 'ok' } },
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

test('validates command settings and collects references in argument and environment order', () => {
  const ref = '$' + '{VAR}';
  const item = {
    command: 'npx',
    args: ['-y', '$' + '{FIRST}', ref],
    env: { LOG_LEVEL: 'debug', TOKEN: '$' + '{LAST}', ALT: ref },
  };
  assert.deepEqual(managedEntrySchema.parse(item), item);
  assert.deepEqual(mcpEntrySecretNames(item), ['FIRST', 'VAR', 'LAST']);
  assert.equal(
    managedEntrySchema.safeParse({ command: 'x'.repeat(1024), args: Array(100).fill('x'.repeat(4096)) }).success,
    true,
  );
  for (const invalid of [
    { command: '' },
    { command: ref },
    { command: 'x'.repeat(1025) },
    { command: 'bad\0' },
    { args: Array(101).fill('x') },
    { args: ['x'.repeat(4097)] },
    { args: ['bad\0'] },
    { env: { [ref]: 'bad' } },
    { env: { 'URL-VAR': 'bad' } },
    { env: { ['V'.repeat(257)]: 'bad' } },
    { env: { TOKEN: 'bad\0' } },
    { env: { TOKEN: 'x'.repeat(4097) } },
    { env: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`V_${i}`, 'v'])) },
    { url: 'https://example.invalid/mcp' },
    { unknown: 'extra' },
  ]) {
    assert.equal(managedEntrySchema.safeParse({ ...item, ...invalid }).success, false);
  }
  assert.equal(managedEntrySchema.safeParse({}).success, false);
});

test('reports the validation errors of the selected entry kind', () => {
  const url = 'https://example.invalid/mcp';
  for (const [entry, path, message] of [
    [
      { url, headers: { Authorization: 'plain' } },
      ['headers', 'Authorization'],
      'Use a secret reference in this header.',
    ],
    [{ url: 'ftp://example.invalid/mcp' }, ['url'], 'Use an HTTP or HTTPS address.'],
    [{ url, type: 'ftp' }, ['type'], 'Use http or sse for the type.'],
    [
      { command: 'npx', env: { 'bad-name': 'plain' } },
      ['env', 'bad-name'],
      'Use a valid environment variable name with at most 256 characters.',
    ],
    [{ command: 'npx', args: '-y' }, ['args'], 'Use a list of arguments.'],
    [{ command: 'npx', url }, [], 'Use exactly one of url or command.'],
    [{}, [], 'Use exactly one of url or command.'],
  ] as const) {
    const result = managedEntrySchema.safeParse(entry);
    assert.equal(result.success, false);
    assert.deepEqual(
      result.error.issues.map(({ path, message }) => ({ path, message })),
      [{ path, message }],
    );
  }
});
