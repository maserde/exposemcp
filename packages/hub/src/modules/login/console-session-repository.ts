import { hash } from 'node:crypto';
import type { Database } from '@exposemcp/hub/db/database.ts';
import type { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { SESSION_CLEANUP_BATCH_SIZE, SESSION_LIFETIME_MS } from './login-constants.ts';

const payloadSchema = z.object({
  userId: z.string().min(1),
  email: z.string().min(1),
  authenticatedAtMs: z.number().int().nonnegative().nullable(),
  refreshToken: z.string().min(1),
  logoutHint: z.string().min(1).nullable(),
});

export type SessionPayload = z.infer<typeof payloadSchema>;

export interface StoredSession {
  payload: SessionPayload;
  checkedAt: string;
}

/** Converts the browser identifier into the only lookup value retained by the Hub. */
export function sessionDigest(sessionId: string): string {
  return hash('sha256', sessionId, 'hex');
}

/** Keeps provider credentials encrypted and never recreates a row during renewal. */
export class ConsoleSessionRepository {
  private readonly db: Kysely<Database>;
  private readonly encryption: Encryption;

  /** Uses the Hub database and its existing key. */
  constructor(db: Kysely<Database>, encryption: Encryption) {
    this.db = db;
    this.encryption = encryption;
  }

  /** Inserts only the fields needed after admission, never Fastify metadata. */
  async create(sessionId: string, payload: SessionPayload): Promise<void> {
    const now = new Date();
    await this.db
      .insertInto('console_sessions')
      .values({
        id_hash: sessionDigest(sessionId),
        user_id: payload.userId,
        payload: await this.encryption.encrypt(JSON.stringify(payloadSchema.parse(payload))),
        checked_at: now.toISOString(),
        expires_at: new Date(now.getTime() + SESSION_LIFETIME_MS).toISOString(),
        created_at: now.toISOString(),
      })
      .execute();
  }

  /** Loads a live login without extending its lifetime. */
  async find(sessionId: string): Promise<StoredSession | null> {
    const row = await this.db
      .selectFrom('console_sessions')
      .select(['payload', 'checked_at'])
      .where('id_hash', '=', sessionDigest(sessionId))
      .where('expires_at', '>', new Date().toISOString())
      .executeTakeFirst();
    if (!row) {
      return null;
    }

    const payload = payloadSchema.parse(JSON.parse(await this.encryption.decrypt(row.payload)));

    return { payload, checkedAt: z.iso.datetime().parse(row.checked_at) };
  }

  /** Commits only if neither logout, expiry nor a newer check won the race. */
  async checked(sessionId: string, session: StoredSession, refreshToken: string): Promise<boolean> {
    const payload = payloadSchema.parse({ ...session.payload, refreshToken });
    const encrypted = await this.encryption.encrypt(JSON.stringify(payload));
    const now = new Date();

    const result = await this.db
      .updateTable('console_sessions')
      .set({
        payload: encrypted,
        checked_at: now.toISOString(),
        expires_at: new Date(now.getTime() + SESSION_LIFETIME_MS).toISOString(),
      })
      .where('id_hash', '=', sessionDigest(sessionId))
      .where('checked_at', '=', session.checkedAt)
      .where('expires_at', '>', now.toISOString())
      .executeTakeFirst();

    return result.numUpdatedRows === 1n;
  }

  /** Ends one browser login. */
  async remove(sessionId: string): Promise<void> {
    await this.db.deleteFrom('console_sessions').where('id_hash', '=', sessionDigest(sessionId)).execute();
  }

  /** Removes at most one indexed batch per cleanup interval. */
  async deleteExpired(): Promise<void> {
    const expired = this.db
      .selectFrom('console_sessions')
      .select('id_hash')
      .where('expires_at', '<=', new Date().toISOString())
      .orderBy('expires_at')
      .limit(SESSION_CLEANUP_BATCH_SIZE);

    await this.db.deleteFrom('console_sessions').where('id_hash', 'in', expired).execute();
  }

  /** Invalidates sessions before publishing a restored snapshot, including pre-session backups. */
  static async invalidateRestored(db: Kysely<Database>): Promise<void> {
    const tables = await db.introspection.getTables();
    if (tables.some(({ name }) => name === 'console_sessions')) {
      await db.deleteFrom('console_sessions').execute();
    }
  }
}
