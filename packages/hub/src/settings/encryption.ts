import { createPrivateFile, readPrivateFile } from '@exposemcp/shared';
import { base64url, CompactEncrypt, compactDecrypt, exportJWK, generateSecret, type JWK } from 'jose';
import { z } from 'zod';

const keySchema = z.object({ kty: z.literal('oct'), k: z.string() });

/** Encrypts secrets with AES-256-GCM in the standard JWE format. The key is outside the database (BE-11). */
export class Encryption {
  private readonly key: Uint8Array;

  private constructor(key: JWK) {
    this.key = base64url.decode(key.k!);
  }

  /** Loads the private encryption key and returns null when the key file is absent. */
  static async load(file: string): Promise<Encryption | null> {
    const key = await readPrivateFile(file, keySchema);
    return key && new Encryption(key);
  }

  /** Generates and writes a new private encryption key for Hub data. */
  static async create(file: string): Promise<Encryption> {
    const key = await exportJWK(await generateSecret('A256GCM', { extractable: true }));
    await createPrivateFile(file, key);
    return new Encryption(key);
  }

  /** Encrypts UTF-8 text as compact JWE using the Hub's saved key. */
  encrypt(text: string): Promise<string> {
    return new CompactEncrypt(new TextEncoder().encode(text))
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .encrypt(this.key);
  }

  /** Decrypts a supported compact JWE and returns the plaintext as UTF-8. */
  async decrypt(encrypted: string): Promise<string> {
    const { plaintext } = await compactDecrypt(encrypted, this.key, {
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
    });
    return new TextDecoder().decode(plaintext);
  }
}
