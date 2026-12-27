import { HUB_IDENTITY, MAX_IDENTITY_PROOF_CHARS } from '@exposemcp/shared/identity/identity-constants.ts';
import type { KeyPair, PublicKey } from '@exposemcp/shared/identity/key-pair.ts';
import { type ProofSubject, signProof, verifyProof } from '@exposemcp/shared/identity/proof.ts';
import { CompactEncrypt, compactDecrypt, exportJWK, generateKeyPair, importJWK } from 'jose';
import { z } from 'zod';
import { mcpSecretAlgorithms, mcpSecretLimits, mcpSecretMessages } from './mcp-secret-constants.ts';

export const secretNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
export const secretValueSchema = z
  .string()
  .min(1)
  .max(mcpSecretLimits.valueChars)
  .refine((value) => !value.includes('\0'), mcpSecretMessages.nul);
const coord = z.base64url().length(43);
export const encryptionPublicKeySchema = z.strictObject({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: coord,
  y: coord,
});
export type EncryptionPublicKey = z.output<typeof encryptionPublicKeySchema>;
export const encryptionAdvertisementSchema = z.strictObject({
  publicKey: encryptionPublicKeySchema,
  proof: z.string().min(1).max(MAX_IDENTITY_PROOF_CHARS),
});
export type EncryptionAdvertisement = z.output<typeof encryptionAdvertisementSchema>;
export interface EncryptionKey {
  publicKey: EncryptionPublicKey;
  privateKey: CryptoKey;
}
export interface EncryptionConnection {
  relayId: string;
  hubNonce: string;
  relayNonce: string;
}
const scopeSchema = z.strictObject({
  relayId: z.string(),
  mcp: z.string(),
  address: z.string().nullable(),
  name: secretNameSchema,
});
const payloadSchema = scopeSchema.extend({ value: secretValueSchema });
export type SecretScope = z.output<typeof scopeSchema>;
export type SecretPayload = z.output<typeof payloadSchema>;
const encryptedSecretSchema = z.strictObject({
  name: secretNameSchema,
  encryptedValue: z
    .string()
    .max(mcpSecretLimits.encryptedChars)
    .regex(/^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
});
export const encryptedSecretsSchema = z
  .array(encryptedSecretSchema)
  .max(mcpSecretLimits.items)
  .refine((items) => new Set(items.map(({ name }) => name)).size === items.length, mcpSecretMessages.duplicate);
export type EncryptedSecret = z.output<typeof encryptedSecretSchema>;

/** Generates the ephemeral key that belongs to this Relay process. */
export async function createEncryptionKey(): Promise<EncryptionKey> {
  const { publicKey, privateKey } = await generateKeyPair(mcpSecretAlgorithms.alg, { crv: 'P-256' });
  const { kty, crv, x, y } = await exportJWK(publicKey);
  return { publicKey: encryptionPublicKeySchema.parse({ kty, crv, x, y }), privateKey };
}

/** Binds the advertised public key to the Relay identity and this connection. */
function keySubject(
  { relayId, hubNonce, relayNonce }: EncryptionConnection,
  { x, y }: EncryptionPublicKey,
): ProofSubject {
  return { issuer: relayId, audience: HUB_IDENTITY, purpose: 'encryption_key', hubNonce, relayNonce, x, y };
}

/** Signs the ephemeral public key once for the current connection. */
export async function advertiseEncryptionKey(
  identity: KeyPair,
  connection: EncryptionConnection,
  publicKey: EncryptionPublicKey,
): Promise<EncryptionAdvertisement> {
  return { publicKey, proof: await signProof(identity, keySubject(connection, publicKey)) };
}

/** Verifies the key proof and checks that the JWK represents a valid public key. */
export async function verifyEncryptionKey(
  identity: PublicKey,
  connection: EncryptionConnection,
  { publicKey, proof }: EncryptionAdvertisement,
): Promise<EncryptionPublicKey> {
  await verifyProof(proof, identity, keySubject(connection, publicKey));
  await importJWK(publicKey, mcpSecretAlgorithms.alg);
  return publicKey;
}

/** Encrypts a single validated secret for its exact destination. */
export async function encryptMcpSecret(key: EncryptionPublicKey, payload: SecretPayload): Promise<EncryptedSecret> {
  try {
    const value = payloadSchema.parse(payload);
    const recipient = await importJWK(key, mcpSecretAlgorithms.alg);
    const encryptedValue = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(value)))
      .setProtectedHeader(mcpSecretAlgorithms)
      .encrypt(recipient);
    return encryptedSecretSchema.parse({ name: value.name, encryptedValue });
  } catch {
    throw new Error(mcpSecretMessages.unreadable);
  }
}

/** Decrypts one secret and refuses a mismatch without returning diagnostic data. */
export async function decryptMcpSecret(key: CryptoKey, encryptedValue: string, scope: SecretScope): Promise<string> {
  try {
    encryptedSecretSchema.parse({ name: scope.name, encryptedValue });
    const result = await compactDecrypt(encryptedValue, key, {
      keyManagementAlgorithms: [mcpSecretAlgorithms.alg],
      contentEncryptionAlgorithms: [mcpSecretAlgorithms.enc],
    });
    const payload = payloadSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.plaintext)));
    if (
      payload.relayId === scope.relayId &&
      payload.mcp === scope.mcp &&
      payload.address === scope.address &&
      payload.name === scope.name
    ) {
      return payload.value;
    }
  } catch {
    // All failures have the same public error and no underlying data.
  }
  throw new Error(mcpSecretMessages.unreadable);
}
