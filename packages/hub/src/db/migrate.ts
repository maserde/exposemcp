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

const access: Migration = {
  async up(db) {
    await db.schema
      .createTable('settings')
      .addColumn('name', 'text', (column) => column.primaryKey().notNull())
      .addColumn('value', 'text', (column) => column.notNull())
      .addColumn('updated_at', 'text', (column) => column.notNull())
      .execute();
    await db.schema
      .createTable('mcps')
      .addColumn('id', 'text', (column) => column.primaryKey().notNull())
      .addColumn('relay_id', 'text', (column) => column.notNull().references('relays.id').onDelete('cascade'))
      .addColumn('name', 'text', (column) => column.notNull())
      .addColumn('hostname', 'text', (column) => column.unique())
      .addColumn('exposed', 'integer', (column) => column.notNull())
      .addColumn('log_inputs', 'integer', (column) => column.notNull())
      .addColumn('created_at', 'text', (column) => column.notNull())
      .addColumn('updated_at', 'text', (column) => column.notNull())
      .addUniqueConstraint('mcps_relay_id_name', ['relay_id', 'name'])
      .execute();
    await db.schema
      .createTable('tools')
      .addColumn('id', 'text', (column) => column.primaryKey().notNull())
      .addColumn('mcp_id', 'text', (column) => column.notNull().references('mcps.id').onDelete('cascade'))
      .addColumn('name', 'text', (column) => column.notNull())
      .addColumn('definition', 'text', (column) => column.notNull())
      .addColumn('reviewed_definition', 'text')
      .addColumn('created_at', 'text', (column) => column.notNull())
      .addColumn('updated_at', 'text', (column) => column.notNull())
      .addUniqueConstraint('tools_mcp_id_name', ['mcp_id', 'name'])
      .execute();
    await db.schema
      .createTable('credentials')
      .addColumn('id', 'text', (column) => column.primaryKey().notNull())
      .addColumn('type', 'text', (column) => column.notNull())
      .addColumn('name', 'text', (column) => column.notNull())
      .addColumn('status', 'text', (column) => column.notNull())
      .addColumn('key_hash', 'text', (column) => column.unique())
      .addColumn('key_hint', 'text')
      .addColumn('expires_at', 'text')
      .addColumn('user_id', 'text')
      .addColumn('user_email', 'text')
      .addColumn('client_id', 'text')
      .addColumn('redirect_uris', 'text')
      .addColumn('requested_mcp_id', 'text', (column) => column.references('mcps.id').onDelete('set null'))
      .addColumn('created_at', 'text', (column) => column.notNull())
      .addColumn('updated_at', 'text', (column) => column.notNull())
      .addUniqueConstraint('credentials_user_id_client_id', ['user_id', 'client_id'])
      .execute();
    await db.schema
      .createTable('credential_mcps')
      .addColumn('credential_id', 'text', (column) => column.notNull().references('credentials.id').onDelete('cascade'))
      .addColumn('mcp_id', 'text', (column) => column.notNull().references('mcps.id').onDelete('cascade'))
      .addColumn('include_future_tools', 'integer', (column) => column.notNull())
      .addPrimaryKeyConstraint('credential_mcps_primary', ['credential_id', 'mcp_id'])
      .execute();
    await db.schema
      .createTable('credential_tools')
      .addColumn('credential_id', 'text', (column) => column.notNull().references('credentials.id').onDelete('cascade'))
      .addColumn('tool_id', 'text', (column) => column.notNull().references('tools.id').onDelete('cascade'))
      .addPrimaryKeyConstraint('credential_tools_primary', ['credential_id', 'tool_id'])
      .execute();
  },

  async down(db) {
    for (const table of ['credential_tools', 'credential_mcps', 'credentials', 'tools', 'mcps', 'settings']) {
      await db.schema.dropTable(table).execute();
    }
  },
};

const rememberedApps: Migration = {
  async up(db) {
    await db.schema
      .alterTable('credentials')
      .addColumn('remember_app', 'integer', (column) => column.notNull().defaultTo(0))
      .execute();
    await db.schema
      .createTable('credential_clients')
      .addColumn('credential_id', 'text', (column) => column.notNull().references('credentials.id').onDelete('cascade'))
      .addColumn('user_id', 'text', (column) => column.notNull())
      .addColumn('client_id', 'text', (column) => column.notNull())
      .addPrimaryKeyConstraint('credential_clients_primary', ['user_id', 'client_id'])
      .execute();
  },

  async down(db) {
    await db.schema.dropTable('credential_clients').execute();
    await db.schema.alterTable('credentials').dropColumn('remember_app').execute();
  },
};

const externalResources: Migration = {
  async up(db) {
    await db.schema
      .createTable('external_resources')
      .addColumn('type', 'text', (column) => column.notNull())
      .addColumn('name', 'text', (column) => column.notNull())
      .addColumn('external_id', 'text')
      .addColumn('created_at', 'text', (column) => column.notNull())
      .addPrimaryKeyConstraint('external_resources_primary', ['type', 'name'])
      .execute();
  },

  async down(db) {
    await db.schema.dropTable('external_resources').execute();
  },
};

const users: Migration = {
  async up(db) {
    await db.schema
      .createTable('users')
      .addColumn('id', 'text', (column) => column.primaryKey().notNull())
      .addColumn('email', 'text', (column) => column.unique().notNull())
      .addColumn('created_at', 'text', (column) => column.notNull())
      .addColumn('updated_at', 'text', (column) => column.notNull())
      .execute();
    await db.schema
      .createTable('user_mcps')
      .addColumn('user_id', 'text', (column) => column.notNull().references('users.id').onDelete('cascade'))
      .addColumn('mcp_id', 'text', (column) => column.notNull().references('mcps.id').onDelete('cascade'))
      .addPrimaryKeyConstraint('user_mcps_primary', ['user_id', 'mcp_id'])
      .execute();
  },

  async down(db) {
    await db.schema.dropTable('user_mcps').execute();
    await db.schema.dropTable('users').execute();
  },
};

const migrations = {
  '001_relays_and_pairing_tokens': initial,
  '002_settings_and_access': access,
  '003_remembered_apps': rememberedApps,
  '004_external_resources': externalResources,
  '005_users': users,
};

/** Returns the ordered migration names used for snapshot compatibility checks. */
export function migrationNames(): string[] {
  return Object.keys(migrations).sort();
}

/** Uses one migration set for SQLite and PostgreSQL, including schema-isolated tests. */
export function createMigrator(db: Kysely<Database>, schema?: string): Migrator {
  return new Migrator({
    db: schema ? db.withSchema(schema) : db,
    migrationTableSchema: schema,
    provider: {
      getMigrations: async () => migrations,
    },
  });
}

/** Applies pending migrations and rethrows the original migration error. */
export async function migrateToLatest(db: Kysely<Database>, schema?: string): Promise<void> {
  const { error } = await createMigrator(db, schema).migrateToLatest();
  if (error !== undefined) {
    throw error;
  }
}
