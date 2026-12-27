import type { Database } from '@exposemcp/hub/db/database.ts';
import type { Kysely } from 'kysely';

interface NewPairingToken {
  id: string;
  relayId: string;
  tokenHash: string;
  expiresAt: Date;
}

export class PairingTokenRepository {
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /** Stores an unused pairing token by hash with its Relay and expiration time. */
  async create({ id, relayId, tokenHash, expiresAt }: NewPairingToken): Promise<void> {
    await this.db
      .insertInto('pairing_tokens')
      .values({
        id,
        relay_id: relayId,
        token_hash: tokenHash,
        expires_at: expiresAt.toISOString(),
        used_at: null,
        created_at: new Date().toISOString(),
      })
      .executeTakeFirst();
  }

  /** Consumes an unexpired, unused pairing token atomically and returns its Relay ID, or null if unavailable. */
  async use(tokenHash: string, now: Date): Promise<string | null> {
    const usedAt = now.toISOString();
    // Checking and marking in the same write prevents parallel callers from both succeeding.
    const row = await this.db
      .updateTable('pairing_tokens')
      .set('used_at', usedAt)
      .where('token_hash', '=', tokenHash)
      .where('used_at', 'is', null)
      .where('expires_at', '>', usedAt)
      .returning('relay_id')
      .executeTakeFirst();
    return row?.relay_id ?? null;
  }
}
