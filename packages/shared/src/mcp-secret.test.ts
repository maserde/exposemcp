import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advertiseEncryptionKey,
  createEncryptionKey,
  createKeyPair,
  decryptMcpSecret,
  encryptMcpSecret,
  verifyEncryptionKey,
} from './index.ts';

const scope = { relayId: 'relay-a', mcp: 'mcp-a', address: 'https://example.invalid/mcp', name: 'TOKEN' };
const payload = { ...scope, value: 'secret-marker-value' };

/** Concatenates byte fields used by the standard Concat KDF fixture. */
function bytes(...fields: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(fields.reduce((sum, field) => sum + field.length, 0));
  let offset = 0;
  for (const field of fields) {
    result.set(field, offset);
    offset += field.length;
  }
  return result;
}

/** Encodes a big-endian unsigned KDF field. */
function uint32(number: number): Uint8Array<ArrayBuffer> {
  const raw = new Uint8Array(4);
  new DataView(raw.buffer).setUint32(0, number);
  return raw;
}

/** Encodes JWE components using only browser APIs. */
function base64url(raw: Uint8Array): string {
  return btoa(String.fromCharCode(...raw))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

test('decrypts compact JWE produced with browser Web Crypto and RFC 7518 Concat KDF', async () => {
  const { publicKey, privateKey } = await createEncryptionKey();
  const { subtle } = globalThis.crypto;
  const algorithm = { name: 'ECDH', namedCurve: 'P-256' };
  const remote = await subtle.importKey('jwk', publicKey, algorithm, false, []);
  const ephemeral = await subtle.generateKey(algorithm, true, ['deriveBits']);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: remote }, ephemeral.privateKey, 256));
  const utf8 = new TextEncoder();
  const enc = utf8.encode('A256GCM');
  const data = bytes(uint32(1), shared, uint32(enc.length), enc, uint32(0), uint32(0), uint32(256));
  const derived = await subtle.digest('SHA-256', data);
  const cek = await subtle.importKey('raw', derived, 'AES-GCM', false, ['encrypt']);
  const { kty, crv, x, y } = await subtle.exportKey('jwk', ephemeral.publicKey);
  const header = base64url(utf8.encode(JSON.stringify({ alg: 'ECDH-ES', enc: 'A256GCM', epk: { kty, crv, x, y } })));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: utf8.encode(header), tagLength: 128 },
      cek,
      utf8.encode(JSON.stringify(payload)),
    ),
  );
  const ciphertext = sealed.slice(0, -16);
  const tag = sealed.slice(-16);
  const jwe = [header, '', base64url(iv), base64url(ciphertext), base64url(tag)].join('.');
  assert.equal(await decryptMcpSecret(privateKey, jwe, scope), 'secret-marker-value');
});

test('rejects the wrong key, destination, changed ciphertext and algorithm with one error', async () => {
  const key = await createEncryptionKey();
  const old = await createEncryptionKey();
  const { encryptedValue } = await encryptMcpSecret(key.publicKey, payload);
  assert.equal(await decryptMcpSecret(key.privateKey, encryptedValue, scope), 'secret-marker-value');
  const refused = { message: 'The secret could not be read. Read the Relay key again and repeat.' };
  await assert.rejects(decryptMcpSecret(old.privateKey, encryptedValue, scope), refused);
  for (const changed of [
    { relayId: 'other' },
    { mcp: 'other' },
    { address: 'https://other.invalid' },
    { name: 'OTHER' },
  ]) {
    await assert.rejects(decryptMcpSecret(key.privateKey, encryptedValue, { ...scope, ...changed }), refused);
  }
  const parts = encryptedValue.split('.');
  const ciphertext = parts[3] ?? '';
  parts[3] = (ciphertext.startsWith('A') ? 'B' : 'A') + ciphertext.slice(1);
  await assert.rejects(decryptMcpSecret(key.privateKey, parts.join('.'), scope), refused);
  const header = JSON.parse(Buffer.from(parts[0] ?? '', 'base64url').toString('utf8'));
  parts[0] = Buffer.from(JSON.stringify({ ...header, enc: 'A128GCM' })).toString('base64url');
  await assert.rejects(decryptMcpSecret(key.privateKey, parts.join('.'), scope), refused);
});

test('binds an advertised key to its identity and nonces', async () => {
  const identity = await createKeyPair();
  const key = await createEncryptionKey();
  const wrong = await createEncryptionKey();
  const connection = { relayId: 'relay-a', hubNonce: 'hub-a', relayNonce: 'relay-nonce-a' };
  const advertisement = await advertiseEncryptionKey(identity, connection, key.publicKey);
  assert.deepEqual(await verifyEncryptionKey(identity.publicKey, connection, advertisement), key.publicKey);
  await assert.rejects(
    verifyEncryptionKey(identity.publicKey, connection, { ...advertisement, publicKey: wrong.publicKey }),
  );
  await assert.rejects(verifyEncryptionKey(identity.publicKey, { ...connection, relayId: 'different' }, advertisement));
  await assert.rejects(
    verifyEncryptionKey(identity.publicKey, { ...connection, hubNonce: 'different' }, advertisement),
  );
});

test('rejects a NUL in a secret without returning its value', async () => {
  const key = await createEncryptionKey();
  await assert.rejects(encryptMcpSecret(key.publicKey, { ...payload, value: 'invisible-value\0bad' }), {
    message: 'The secret could not be read. Read the Relay key again and repeat.',
  });
});
