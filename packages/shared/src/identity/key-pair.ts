import { exportJWK, generateKeyPair, type JWK } from 'jose';
import { z } from 'zod';

export const publicKeySchema = z.strictObject({
  kty: z.literal('OKP'),
  crv: z.literal('Ed25519'),
  x: z.string().length(43),
});
export type PublicKey = z.infer<typeof publicKeySchema>;

export const keyPairSchema = z.object({
  publicKey: publicKeySchema,
  privateKey: publicKeySchema.extend({ d: z.string().length(43) }),
});
export type KeyPair = z.infer<typeof keyPairSchema>;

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

function pickKey({ kty, crv, x, d }: JWK): SelectedJwk {
  return { kty, crv, x, ...(d !== undefined && { d }) };
}
