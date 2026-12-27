import { createHash, randomBytes } from 'node:crypto';
import { API_KEY_PREFIX, API_KEY_RANDOM_BYTES } from '../modules/credentials/credentials-constants.ts';

/** The prefix makes a leaked key easy to recognize, and tells it apart from an OAuth token. */
export function createApiKey(): string {
  return API_KEY_PREFIX + randomBytes(API_KEY_RANDOM_BYTES).toString('base64url');
}

/** Recognizes the API key prefix without validating the credential. */
export function isApiKey(token: string): boolean {
  return token.startsWith(API_KEY_PREFIX);
}

/** The key is long and random, so a plain hash is enough to protect it in the database. */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}
