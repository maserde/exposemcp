import type { Kysely } from 'kysely';
import { type Migration, Migrator } from 'kysely/migration';
import type { Database } from './database.ts';

const initial: Migration = {
  /** Creates the Hub's Relay and pairing token tables. */
  async up(db) {
    await db.schema
      .createTable('relays')
      .addColumn('id', 'text', (column) => column.primaryKey().notNull())
      .addColumn('name', 'text', (column) => column.unique().notNull())
      .addColumn('public_key', 'text')
      .addColumn('paired_at', 'text')
      .addColumn('created_at', 'text', (column) => column.notNull())
      .addColumn('updated_at', 'text', (column) => column.notNull())
      .execute();
    await db.schema
      .createTable('pairing_tokens')
      .addColumn('id', 'text', (column) => column.primaryKey().notNull())
      .addColumn('relay_id', 'text', (column) => column.notNull().references('relays.id').onDelete('cascade'))
      .addColumn('token_hash', 'text', (column) => column.unique().notNull())
      .addColumn('expires_at', 'text', (column) => column.notNull())
      .addColumn('used_at', 'text')
      .addColumn('created_at', 'text', (column) => column.notNull())
      .execute();
  },

  /** Drops the dependent table before dropping Relays. */
  async down(db) {
    await db.schema.dropTable('pairing_tokens').execute();
    await db.schema.dropTable('relays').execute();
  },
};

/** Uses one migration set for SQLite and PostgreSQL, including schema-isolated tests. */
export function createMigrator(db: Kysely<Database>, schema?: string): Migrator {
  return new Migrator({
    db: schema ? db.withSchema(schema) : db,
    migrationTableSchema: schema,
    provider: { getMigrations: async () => ({ '001_relays_and_pairing_tokens': initial }) },
  });
}

/** Applies pending migrations and rethrows the original migration error. */
export async function migrateToLatest(db: Kysely<Database>, schema?: string): Promise<void> {
  const { error } = await createMigrator(db, schema).migrateToLatest();
  if (error !== undefined) {
    throw error;
  }
}
