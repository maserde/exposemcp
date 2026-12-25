import { readFile, rename, writeFile } from 'node:fs/promises';
import { exportJWK, generateKeyPair, type JWK } from 'jose';
import { z } from 'zod';

const ALGORITHM = 'EdDSA';

export const publicKeySchema = z.strictObject({
  kty: z.literal('OKP'),
  crv: z.literal('Ed25519'),
  x: z.string().length(43),
});
export type PublicKey = z.infer<typeof publicKeySchema>;

const keyPairSchema = z.object({
  publicKey: publicKeySchema,
  privateKey: publicKeySchema.extend({ d: z.string().length(43) }),
});
export type KeyPair = z.infer<typeof keyPairSchema>;

export async function createKeyPair(): Promise<KeyPair> {
  const { publicKey, privateKey } = await generateKeyPair(ALGORITHM, { crv: 'Ed25519', extractable: true });
  return keyPairSchema.parse({ publicKey: pickKey(await exportJWK(publicKey)), privateKey: pickKey(await exportJWK(privateKey)) });
}

/** Saves a new key pair. It fails if the file exists, so a key is never replaced by accident (BE-27). */
export async function saveNewKeyPair(file: string, keyPair: KeyPair): Promise<void> {
  await writeFile(file, JSON.stringify(keyPair), { mode: 0o600, flag: 'wx' });
}

/** Replaces a key pair in one step, so a crash never leaves a damaged file. */
export async function replaceKeyPair(file: string, keyPair: KeyPair): Promise<void> {
  const next = `${file}.next`;
  await writeFile(next, JSON.stringify(keyPair), { mode: 0o600 });
  await rename(next, file);
}

export async function loadKeyPair(file: string): Promise<KeyPair> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (cause) {
    throw new Error(`Cannot read the key file ${file}`, { cause });
  }
  // The cause is left out on purpose: a JSON error can contain a part of the private key.
  const parsed = keyPairSchema.safeParse(parseJson(text));
  if (!parsed.success) throw new Error(`The key file ${file} is damaged`);
  return parsed.data;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function pickKey({ kty, crv, x, d }: JWK) {
  return { kty, crv, x, ...(d !== undefined && { d }) };
}
