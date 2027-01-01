import type { Kysely } from 'kysely';
import { type Migration, Migrator } from 'kysely/migration';
import type { Database } from './database.ts';

type MigrationDatabase = Parameters<Migration['up']>[0];

/** The name of the setting that the removed auto-approval switch saved. Migration 016 deletes it. */
const LEGACY_AUTO_APPROVAL_SETTING = 'auto_approval';

const initial: Migration = {
  /** Creates the Hub's Relay and pairing token tables. */
  async up(db: MigrationDatabase): Promise<void> {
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
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.dropTable('pairing_tokens').execute();
    await db.schema.dropTable('relays').execute();
  },
};

const access: Migration = {
  /** Creates Hub settings, MCP catalog, credential, and credential access tables. */
  async up(db: MigrationDatabase): Promise<void> {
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

  /** Drops Hub settings, MCP catalog, credential, and credential access tables. */
  async down(db: MigrationDatabase): Promise<void> {
    for (const table of ['credential_tools', 'credential_mcps', 'credentials', 'tools', 'mcps', 'settings']) {
      await db.schema.dropTable(table).execute();
    }
  },
};

const rememberedApps: Migration = {
  /** Adds support for remembering a client across multiple OAuth registrations. */
  async up(db: MigrationDatabase): Promise<void> {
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

  /** Removes remembered client registrations and the corresponding credential setting. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.dropTable('credential_clients').execute();
    await db.schema.alterTable('credentials').dropColumn('remember_app').execute();
  },
};

const externalResources: Migration = {
  /** Creates the ownership inventory for externally managed resources. */
  async up(db: MigrationDatabase): Promise<void> {
    await db.schema
      .createTable('external_resources')
      .addColumn('type', 'text', (column) => column.notNull())
      .addColumn('name', 'text', (column) => column.notNull())
      .addColumn('external_id', 'text')
      .addColumn('created_at', 'text', (column) => column.notNull())
      .addPrimaryKeyConstraint('external_resources_primary', ['type', 'name'])
      .execute();
  },

  /** Drops the ownership inventory for externally managed resources. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.dropTable('external_resources').execute();
  },
};

const users: Migration = {
  /** Creates listed users and their direct MCP grants. */
  async up(db: MigrationDatabase): Promise<void> {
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

  /** Drops listed users and their direct MCP grants. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.dropTable('user_mcps').execute();
    await db.schema.dropTable('users').execute();
  },
};

// "access group" is the old name of "MCP tool group" (BE-90). This released migration keeps its original names.
const accessGroups: Migration = {
  /** Introduces tool-level user access without granting tools reported later (BE-62). */
  async up(db: MigrationDatabase): Promise<void> {
    await db.schema
      .createTable('access_groups')
      .addColumn('id', 'text', (column) => column.primaryKey().notNull())
      .addColumn('name', 'text', (column) => column.unique().notNull())
      .addColumn('created_at', 'text', (column) => column.notNull())
      .addColumn('updated_at', 'text', (column) => column.notNull())
      .execute();
    for (const [table, first, firstRef, second, secondRef] of [
      ['access_group_mcps', 'access_group_id', 'access_groups.id', 'mcp_id', 'mcps.id'],
      ['access_group_tools', 'access_group_id', 'access_groups.id', 'tool_id', 'tools.id'],
      ['user_access_groups', 'user_id', 'users.id', 'access_group_id', 'access_groups.id'],
      ['credential_access_groups', 'credential_id', 'credentials.id', 'access_group_id', 'access_groups.id'],
      ['user_tools', 'user_id', 'users.id', 'tool_id', 'tools.id'],
    ] as const) {
      const relation = db.schema
        .createTable(table)
        .addColumn(first, 'text', (column) => column.notNull().references(firstRef).onDelete('cascade'))
        .addColumn(second, 'text', (column) => column.notNull().references(secondRef).onDelete('cascade'))
        .addPrimaryKeyConstraint(`${table}_primary`, [first, second]);
      await (table === 'access_group_mcps'
        ? relation.addColumn('include_future_tools', 'integer', (column) => column.notNull())
        : relation
      ).execute();
      await db.schema.createIndex(`${table}_${second}_index`).on(table).column(second).execute();
    }
    await db.schema
      .alterTable('user_mcps')
      .addColumn('include_future_tools', 'integer', (column) => column.notNull().defaultTo(0))
      .execute();
    for (const column of ['workos_user_id', 'name', 'picture_url']) {
      await db.schema.alterTable('users').addColumn(column, 'text').execute();
    }
    await db.schema.createIndex('users_workos_user_id_unique').on('users').column('workos_user_id').unique().execute();
    await db
      .insertInto('user_tools')
      .columns(['user_id', 'tool_id'])
      .expression(
        db
          .selectFrom('user_mcps')
          .innerJoin('tools', 'tools.mcp_id', 'user_mcps.mcp_id')
          .select(['user_mcps.user_id', 'tools.id']),
      )
      .execute();
  },

  /** Drops only the schema introduced in this migration. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.dropIndex('users_workos_user_id_unique').execute();
    for (const column of ['workos_user_id', 'name', 'picture_url']) {
      await db.schema.alterTable('users').dropColumn(column).execute();
    }
    await db.schema.alterTable('user_mcps').dropColumn('include_future_tools').execute();
    for (const table of [
      'user_tools',
      'credential_access_groups',
      'user_access_groups',
      'access_group_tools',
      'access_group_mcps',
      'access_groups',
    ]) {
      await db.schema.dropTable(table).execute();
    }
  },
};

const lastUsed: Migration = {
  /** Adds an optional last-used timestamp to stored credentials. */
  async up(db: MigrationDatabase): Promise<void> {
    await db.schema.alterTable('credentials').addColumn('last_used_at', 'text').execute();
  },
  /** Removes the last-used timestamp from stored credentials. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.alterTable('credentials').dropColumn('last_used_at').execute();
  },
};

const disconnected: Migration = {
  /** Adds the authentication cutoff for disconnected clients. */
  async up(db: MigrationDatabase): Promise<void> {
    await db.schema.alterTable('credentials').addColumn('disconnected_at', 'text').execute();
  },
  /** Removes the authentication cutoff without removing clients. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.alterTable('credentials').dropColumn('disconnected_at').execute();
  },
};

const roles: Migration = {
  /** Adds roles and attaches them to existing users without rebuilding the users table. */
  async up(db: MigrationDatabase): Promise<void> {
    await db.schema
      .createTable('roles')
      .addColumn('id', 'text', (column) => column.primaryKey().notNull())
      .addColumn('name', 'text', (column) => column.unique().notNull())
      .addColumn('created_at', 'text', (column) => column.notNull())
      .addColumn('updated_at', 'text', (column) => column.notNull())
      .execute();
    await db.schema
      .createTable('role_actions')
      .addColumn('role_id', 'text', (column) => column.notNull().references('roles.id').onDelete('cascade'))
      .addColumn('action', 'text', (column) => column.notNull())
      .addPrimaryKeyConstraint('role_actions_primary', ['role_id', 'action'])
      .execute();
    await db.schema
      .alterTable('users')
      .addColumn('role_id', 'text', (column) => column.references('roles.id').onDelete('restrict'))
      .execute();
    await db.schema.createIndex('users_role_id_index').on('users').column('role_id').execute();
  },

  /** Removes the outgoing reference before dropping roles, leaving existing user rows intact. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.dropIndex('users_role_id_index').execute();
    await db.schema.alterTable('users').dropColumn('role_id').execute();
    await db.schema.dropTable('role_actions').execute();
    await db.schema.dropTable('roles').execute();
  },
};

// "access group" is the old name of "MCP tool group" (BE-90). Keep both sides for rollback.
const groupTableNames = [
  ['access_groups', 'mcp_tool_groups'],
  ['access_group_mcps', 'mcp_tool_group_mcps'],
  ['access_group_tools', 'mcp_tool_group_tools'],
  ['user_access_groups', 'user_mcp_tool_groups'],
  ['credential_access_groups', 'credential_mcp_tool_groups'],
] as const;
const groupIdColumns = ['access_group_id', 'mcp_tool_group_id'] as const;
const groupActionNames = [
  ['access_groups.read', 'mcp_tool_groups.read'],
  ['access_groups.manage', 'mcp_tool_groups.manage'],
] as const;

/** Renames tables, their group ID columns and saved actions without copying or deleting rows. */
async function renameMcpToolGroups(db: MigrationDatabase, from: 0 | 1, to: 0 | 1): Promise<void> {
  for (const names of groupTableNames) {
    await db.schema.alterTable(names[from]).renameTo(names[to]).execute();
    if (names !== groupTableNames[0]) {
      await db.schema.alterTable(names[to]).renameColumn(groupIdColumns[from], groupIdColumns[to]).execute();
    }
  }
  for (const names of groupActionNames) {
    await db.updateTable('role_actions').set({ action: names[to] }).where('action', '=', names[from]).execute();
  }
}

const mcpToolGroups: Migration = {
  up: (db: MigrationDatabase): Promise<void> => renameMcpToolGroups(db, 0, 1),
  down: (db: MigrationDatabase): Promise<void> => renameMcpToolGroups(db, 1, 0),
};

const oauth: Migration = {
  /** Creates encrypted provider storage and grant-bound logins. */
  async up(db: MigrationDatabase): Promise<void> {
    await db.schema
      .createTable('oauth_records')
      .addColumn('model', 'text', (c) => c.notNull())
      .addColumn('id_hash', 'text', (c) => c.notNull())
      .addColumn('grant_id', 'text')
      .addColumn('uid', 'text')
      .addColumn('payload', 'text', (c) => c.notNull())
      .addColumn('consumed_at', 'text')
      .addColumn('expires_at', 'text')
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('oauth_records_primary', ['model', 'id_hash'])
      .execute();

    await db.schema.createIndex('oauth_records_grant_id').on('oauth_records').columns(['grant_id']).execute();
    await db.schema.createIndex('oauth_records_uid').on('oauth_records').columns(['uid']).execute();
    await db.schema.createIndex('oauth_records_expires_at').on('oauth_records').columns(['expires_at']).execute();
    await db.schema
      .createIndex('oauth_records_model_expires_at')
      .on('oauth_records')
      .columns(['model', 'expires_at'])
      .execute();

    await db.schema
      .createTable('oauth_logins')
      .addColumn('grant_id', 'text', (c) => c.notNull())
      .addColumn('user_id', 'text', (c) => c.notNull())
      .addColumn('client_id', 'text', (c) => c.notNull())
      .addColumn('email', 'text', (c) => c.notNull())
      .addColumn('email_verified', 'integer', (c) => c.notNull())
      .addColumn('name', 'text')
      .addColumn('picture_url', 'text')
      .addColumn('refresh_token', 'text')
      .addColumn('checked_at', 'text')
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('oauth_logins_primary', ['grant_id'])
      .execute();
    await db.schema
      .createIndex('oauth_logins_user_id_client_id_created_at')
      .on('oauth_logins')
      .columns(['user_id', 'client_id', 'created_at'])
      .execute();
  },
  /** Removes only OAuth storage. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.dropTable('oauth_logins').execute();
    await db.schema.dropTable('oauth_records').execute();
  },
};

const hubTokens: Migration = {
  /** Ends legacy OAuth sessions without touching approvals, blocked clients, or API keys. */
  async up(db: MigrationDatabase): Promise<void> {
    await db
      .updateTable('credentials')
      .set({ disconnected_at: new Date().toISOString() })
      .where('type', '=', 'oauth_grant')
      .where('status', '!=', 'revoked')
      .execute();
  },

  /** Previous cutoffs and WorkOS sessions cannot be restored; clearing cutoffs could revive old access. */
  async down(): Promise<void> {
    return;
  },
};

const consoleSessions: Migration = {
  /** Indexes browser sessions by digest, provider account and expiry. */
  async up(db: MigrationDatabase): Promise<void> {
    await db.schema
      .createTable('console_sessions')
      .addColumn('id_hash', 'text', (column) => column.notNull().primaryKey())
      .addColumn('user_id', 'text', (column) => column.notNull())
      .addColumn('payload', 'text', (column) => column.notNull())
      .addColumn('checked_at', 'text', (column) => column.notNull())
      .addColumn('expires_at', 'text', (column) => column.notNull())
      .addColumn('created_at', 'text', (column) => column.notNull())
      .execute();

    for (const column of ['user_id', 'expires_at']) {
      await db.schema.createIndex(`console_sessions_${column}`).on('console_sessions').column(column).execute();
    }
  },

  /** Removes only console sessions. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.dropTable('console_sessions').execute();
  },
};

const loginUserId: Migration = {
  /** Preserves all links and the existing unique index on both database engines. */
  async up(db: MigrationDatabase): Promise<void> {
    await db.schema.alterTable('users').renameColumn('workos_user_id', 'login_user_id').execute();
  },

  /** Restores the previous column without rewriting identities. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.alterTable('users').renameColumn('login_user_id', 'workos_user_id').execute();
  },
};

const loginConfirmation: Migration = {
  /** Existing checks prove token validity, not when the stored email was confirmed. */
  async up(db: MigrationDatabase): Promise<void> {
    await db.schema.alterTable('oauth_logins').addColumn('identity_confirmed_at', 'text').execute();
  },

  /** Removes only the identity timestamp. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.alterTable('oauth_logins').dropColumn('identity_confirmed_at').execute();
  },
};

const clientsWithoutApproval: Migration = {
  /** Removes waiting clients, the obsolete opt-in for redirect recognition and the old auto-approval setting. */
  async up(db: MigrationDatabase): Promise<void> {
    await db.deleteFrom('credentials').where('status', '=', 'pending').execute();
    await db.schema.alterTable('credentials').dropColumn('remember_app').execute();
    await db.deleteFrom('settings').where('name', '=', LEGACY_AUTO_APPROVAL_SETTING).execute();
  },

  /** Restores the old default column. Deleted waiting clients and the old setting do not come back. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema
      .alterTable('credentials')
      .addColumn('remember_app', 'integer', (column) => column.notNull().defaultTo(0))
      .execute();
  },
};

const mcpGroupLinks: Migration = {
  /** Keeps overrides separate because replacing grants rewrites all membership rows. */
  async up(db: MigrationDatabase): Promise<void> {
    await db.schema.alterTable('mcp_tool_groups').addColumn('label', 'text').execute();
    await db.schema.alterTable('mcp_tool_groups').addColumn('link_hostname', 'text').execute();
    await db.schema
      .alterTable('mcp_tool_groups')
      .addColumn('link_enabled', 'integer', (column) => column.notNull().defaultTo(0))
      .execute();

    await db.schema
      .createIndex('mcp_tool_groups_link_hostname')
      .unique()
      .on('mcp_tool_groups')
      .column('link_hostname')
      .execute();

    await db.schema
      .createTable('mcp_tool_group_prefixes')
      .addColumn('mcp_tool_group_id', 'text', (column) =>
        column.notNull().references('mcp_tool_groups.id').onDelete('cascade'),
      )
      .addColumn('mcp_id', 'text', (column) => column.notNull().references('mcps.id').onDelete('cascade'))
      .addColumn('prefix', 'text', (column) => column.notNull())
      .addPrimaryKeyConstraint('mcp_tool_group_prefixes_pk', ['mcp_tool_group_id', 'mcp_id'])
      .execute();
  },

  /** Removes only link metadata and overrides, leaving grants intact. */
  async down(db: MigrationDatabase): Promise<void> {
    await db.schema.dropTable('mcp_tool_group_prefixes').execute();
    await db.schema.dropIndex('mcp_tool_groups_link_hostname').execute();

    for (const column of ['link_enabled', 'link_hostname', 'label']) {
      await db.schema.alterTable('mcp_tool_groups').dropColumn(column).execute();
    }
  },
};

const migrations = {
  '001_relays_and_pairing_tokens': initial,
  '002_settings_and_access': access,
  '003_remembered_apps': rememberedApps,
  '004_external_resources': externalResources,
  '005_users': users,
  '006_access_groups': accessGroups,
  '007_credential_last_used': lastUsed,
  '008_credential_disconnected_at': disconnected,
  '009_roles': roles,
  '010_mcp_tool_groups': mcpToolGroups,
  '011_oauth': oauth,
  '012_hub_tokens': hubTokens,
  '013_console_sessions': consoleSessions,
  '014_login_user_id': loginUserId,
  '015_login_confirmation': loginConfirmation,
  '016_clients_without_approval': clientsWithoutApproval,
  '017_mcp_group_links': mcpGroupLinks,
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
      /** Supplies the Hub's migration registry to Kysely. */
      getMigrations: async (): Promise<typeof migrations> => migrations,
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
