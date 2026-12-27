import type { Database, RelayTable } from '@exposemcp/hub/db/database.ts';
import { type PublicKey, publicKeySchema } from '@exposemcp/shared';
import type { Kysely } from 'kysely';

export interface Relay {
  id: string;
  name: string;
  publicKey: PublicKey | null;
  pairedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Maps a Relay row and validates its stored public key when present. */
function toRelay(row: RelayTable): Relay {
  return {
    id: row.id,
    name: row.name,
    publicKey: row.public_key === null ? null : publicKeySchema.parse(JSON.parse(row.public_key)),
    pairedAt: row.paired_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class RelayRepository {
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /** Stores an unpaired Relay without a public key. */
  async create({ id, name }: Pick<Relay, 'id' | 'name'>): Promise<Relay> {
    const now = new Date().toISOString();
    const row = await this.db
      .insertInto('relays')
      .values({
        id,
        name,
        public_key: null,
        paired_at: null,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRelay(row);
  }

  /** Returns the saved Relay by ID, or null if it is absent. */
  async findById(id: string): Promise<Relay | null> {
    const row = await this.db.selectFrom('relays').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toRelay(row) : null;
  }

  /** Returns saved Relays ordered by name, regardless of their connection status. */
  async list(): Promise<Relay[]> {
    const rows = await this.db.selectFrom('relays').selectAll().orderBy('name').execute();
    return rows.map(toRelay);
  }

  /** A planned change can only replace the key that authorized it. */
  async setPublicKey(id: string, publicKey: PublicKey, expected?: PublicKey): Promise<Relay | null> {
    const now = new Date().toISOString();
    const update = this.db
      .updateTable('relays')
      .set({
        public_key: JSON.stringify(publicKeySchema.parse(publicKey)),
        paired_at: now,
        updated_at: now,
      })
      .where('id', '=', id);
    const row = await (expected === undefined
      ? update
      : update.where('public_key', '=', JSON.stringify(publicKeySchema.parse(expected)))
    )
      .returningAll()
      .executeTakeFirst();
    return row ? toRelay(row) : null;
  }

  /** Deletes a saved Relay and reports whether it existed. */
  async delete(id: string): Promise<boolean> {
    const row = await this.db.deleteFrom('relays').where('id', '=', id).returning('id').executeTakeFirst();
    return row !== undefined;
  }
}
