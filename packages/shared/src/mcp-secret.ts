import { HUB_IDENTITY, MAX_IDENTITY_PROOF_CHARS } from '@exposemcp/shared/identity/identity-constants.ts';
import type { KeyPair, PublicKey } from '@exposemcp/shared/identity/key-pair.ts';
import { type ProofSubject, signProof, verifyProof } from '@exposemcp/shared/identity/proof.ts';
import { compactDecrypt, exportJWK, generateKeyPair, importJWK } from 'jose';
import { z } from 'zod';
import { mcpSecretAlgorithms, mcpSecretMessages } from './mcp-secret-constants.ts';
import {
  type EncryptionPublicKey,
  encryptedSecretSchema,
  encryptionPublicKeySchema,
  type SecretScope,
  secretPayloadSchema,
} from './mcp-secret-encryption.ts';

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

/** Decrypts one secret and refuses a mismatch without returning diagnostic data. */
export async function decryptMcpSecret(key: CryptoKey, encryptedValue: string, scope: SecretScope): Promise<string> {
  try {
    encryptedSecretSchema.parse({ name: scope.name, encryptedValue });
    const result = await compactDecrypt(encryptedValue, key, {
      keyManagementAlgorithms: [mcpSecretAlgorithms.alg],
      contentEncryptionAlgorithms: [mcpSecretAlgorithms.enc],
    });
    const payload = secretPayloadSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.plaintext)),
    );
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
