import { createHash, randomBytes } from 'node:crypto';

const PREFIX = 'mcpk_';

/** The prefix makes a leaked key easy to recognize, and tells it apart from an OAuth token. */
export function createApiKey(): string {
  return PREFIX + randomBytes(32).toString('base64url');
}

export function isApiKey(token: string): boolean {
  return token.startsWith(PREFIX);
}

/** The key is long and random, so a plain hash is enough to protect it in the database. */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}
