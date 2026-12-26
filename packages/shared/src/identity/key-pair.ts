import { exportJWK, generateKeyPair, type JWK } from 'jose';
import { z } from 'zod';
import { ED25519_KEY_PART_CHARS } from './identity-constants.ts';

export const publicKeySchema = z.strictObject({
  kty: z.literal('OKP'),
  crv: z.literal('Ed25519'),
  x: z.string().length(ED25519_KEY_PART_CHARS),
});
export type PublicKey = z.infer<typeof publicKeySchema>;

export const keyPairSchema = z.object({
  publicKey: publicKeySchema,
  privateKey: publicKeySchema.extend({ d: z.string().length(ED25519_KEY_PART_CHARS) }),
});
export type KeyPair = z.infer<typeof keyPairSchema>;

/** Generates an Ed25519 key pair in the project's validated JWK format. */
export async function createKeyPair(): Promise<KeyPair> {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  return keyPairSchema.parse({
    publicKey: pickKey(await exportJWK(publicKey)),
    privateKey: pickKey(await exportJWK(privateKey)),
  });
}

interface SelectedJwk {
  kty: JWK['kty'];
  crv: string | undefined;
  x: string | undefined;
  d?: string | undefined;
}

/** Keeps the JWK fields used by the project, including private material only when present. */
function pickKey({ kty, crv, x, d }: JWK): SelectedJwk {
  return { kty, crv, x, ...(d !== undefined && { d }) };
}
