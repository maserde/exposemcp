/* The console runs this in the browser, so nothing here may import a module of Node. */
import { CompactEncrypt, importJWK } from 'jose';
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
const scopeSchema = z.strictObject({
  relayId: z.string(),
  mcp: z.string(),
  address: z.string().nullable(),
  name: secretNameSchema,
});
export const secretPayloadSchema = scopeSchema.extend({ value: secretValueSchema });
export type SecretScope = z.output<typeof scopeSchema>;
export type SecretPayload = z.output<typeof secretPayloadSchema>;
export const encryptedSecretSchema = z.strictObject({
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

/** Encrypts a single validated secret for its exact destination. */
export async function encryptMcpSecret(key: EncryptionPublicKey, payload: SecretPayload): Promise<EncryptedSecret> {
  try {
    const value = secretPayloadSchema.parse(payload);
    const recipient = await importJWK(key, mcpSecretAlgorithms.alg);
    const encryptedValue = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(value)))
      .setProtectedHeader(mcpSecretAlgorithms)
      .encrypt(recipient);
    return encryptedSecretSchema.parse({ name: value.name, encryptedValue });
  } catch {
    throw new Error(mcpSecretMessages.unreadable);
  }
}
