import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, type TestContext, test } from 'node:test';
import { HubIdentityStore } from '@exposemcp/hub/identity/hub-identity-store.ts';
import type { Credential, CredentialMetadata } from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import { CredentialRepository } from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import {
  CredentialService,
  type CredentialServiceOptions,
} from '@exposemcp/hub/modules/credentials/credential-service.ts';
import { ExternalResourceRepository } from '@exposemcp/hub/modules/external-resources/external-resource-repository.ts';
import { McpToolGroupRepository } from '@exposemcp/hub/modules/mcp-tool-groups/mcp-tool-group-repository.ts';
import { McpToolGroupService } from '@exposemcp/hub/modules/mcp-tool-groups/mcp-tool-group-service.ts';
import { McpRepository } from '@exposemcp/hub/modules/mcps/mcp-repository.ts';
import { PairingTokenRepository } from '@exposemcp/hub/modules/relays/pairing-token-repository.ts';
import { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import { RelayRepository } from '@exposemcp/hub/modules/relays/relay-repository.ts';
import { RelayService, type RelayServiceOptions } from '@exposemcp/hub/modules/relays/relay-service.ts';
import { RoleService } from '@exposemcp/hub/modules/roles/role-service.ts';
import { UserRepository } from '@exposemcp/hub/modules/users/user-repository.ts';
import { McpHostnames } from '@exposemcp/hub/settings/mcp-hostnames.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { dropTestPostgres, openTestPostgres } from '@exposemcp/hub/testing/test-postgres.ts';
import { createKeyPair, HUB_IDENTITY, type KeyPair, type PublicKey, signProof } from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';
import type {
  PluginTransformQueryArgs,
  PluginTransformResultArgs,
  QueryResult,
  RootOperationNode,
  UnknownRow,
} from 'kysely';
import { type Kysely, type KyselyPlugin, sql } from 'kysely';
import pino from 'pino';
import { type Database, openDatabase } from './database.ts';
import { createMigrator, migrateToLatest } from './migrate.ts';

interface ReportedToolDefinition {
  [key: string]: unknown;
  name: string;
  inputSchema: ReportedToolInput;
}
interface ReportedToolInput {
  type: 'object';
  [key: string]: unknown;
}

const postgresUrl = process.env.TEST_POSTGRES_URL;
const publicKey: PublicKey = { kty: 'OKP', crv: 'Ed25519', x: 'A'.repeat(43) };
const now = new Date('2026-12-25T12:00:00.000Z');
const later = new Date('2026-12-25T12:00:01.000Z');
/** A public address stand-in for tests that only check the database. */
const noAddresses = { updateOrFail: async (): Promise<void> => {} };

for (const dialect of ['SQLite', 'PostgreSQL'] as const) {
  describe(dialect, { skip: dialect === 'PostgreSQL' && !postgresUrl }, () => {
    const schema = dialect === 'PostgreSQL' ? `hub_test_${randomUUID().replaceAll('-', '')}` : undefined;
    let db: Kysely<Database>;
    let relays: RelayRepository;
    let tokens: PairingTokenRepository;
    let settings: SettingsRepository;
    let mcps: McpRepository;
    let credentials: CredentialRepository;
    let external: ExternalResourceRepository;

    after(async () => {
      await db?.destroy();
      if (schema) {
        await dropTestPostgres(schema);
      }
    });

    before(async () => {
      db = schema ? await openTestPostgres(schema) : openDatabase(':memory:');
      const scoped = schema ? db.withSchema(schema) : db;
      relays = new RelayRepository(scoped);
      tokens = new PairingTokenRepository(scoped);
      settings = new SettingsRepository(scoped);
      mcps = new McpRepository(scoped);
      credentials = new CredentialRepository(scoped);
      external = new ExternalResourceRepository(scoped);
      await migrateToLatest(db, schema);
    });

    test('preserves a linked subject when renaming the login column in both directions', async () => {
      const migrator = createMigrator(db, schema);
      const scoped = schema ? db.withSchema(schema) : db;
      const stamp = now.toISOString();

      await scoped
        .insertInto('users')
        .values({
          id: 'linked',
          email: 'linked@example.com',
          login_user_id: 'original-subject',
          name: null,
          picture_url: null,
          created_at: stamp,
          updated_at: stamp,
        })
        .execute();

      assert.equal((await migrator.migrateTo('013_console_sessions')).error, undefined);

      const legacy = await scoped
        .selectFrom('users')
        .select(sql<string>`workos_user_id`.as('subject'))
        .where('id', '=', 'linked')
        .executeTakeFirstOrThrow();
      assert.equal(legacy.subject, 'original-subject');

      await migrateToLatest(db, schema);

      const row = await scoped
        .selectFrom('users')
        .select('login_user_id')
        .where('id', '=', 'linked')
        .executeTakeFirstOrThrow();
      assert.equal(row.login_user_id, 'original-subject');

      await scoped.deleteFrom('users').where('id', '=', 'linked').execute();
    });

    test('017 preserves groups, reserves unique hostnames and rolls back only link settings', async () => {
      const migrator = createMigrator(db, schema);
      const scoped = schema ? db.withSchema(schema) : db;
      const times = { created_at: now.toISOString(), updated_at: now.toISOString() };
      const original = ['first17', 'second17'].map((id) => ({ id, name: id, ...times }));
      const ids = original.map(({ id }) => id);
      const groups = scoped.selectFrom('mcp_tool_groups').selectAll().where('id', 'in', ids).orderBy('id');

      assert.equal((await migrator.migrateTo('016_clients_without_approval')).error, undefined);

      try {
        await scoped.insertInto('mcp_tool_groups').values(original).execute();
        await migrateToLatest(db, schema);

        assert.deepEqual(
          await groups.execute(),
          original.map((row) => ({
            ...row,
            label: null,
            link_hostname: null,
            link_enabled: 0,
          })),
        );
        assert.deepEqual(await scoped.selectFrom('mcp_tool_group_prefixes').selectAll().execute(), []);

        const reserve = scoped.updateTable('mcp_tool_groups').set({ link_hostname: 'mcp-test.example.com' });
        await reserve.where('id', '=', 'first17').execute();
        await assert.rejects(reserve.where('id', '=', 'second17').execute(), /unique/i);

        assert.equal((await migrator.migrateDown()).error, undefined);
        assert.deepEqual(await groups.execute(), original);

        const tables = await db.introspection.getTables();
        assert.ok(!tables.some((table) => table.schema === schema && table.name === 'mcp_tool_group_prefixes'));
      } finally {
        await scoped.deleteFrom('mcp_tool_groups').where('id', 'in', ids).execute();
        await migrateToLatest(db, schema);
      }
    });

    test('016 removes pending clients and remember_app and restores only the default column on rollback', async () => {
      const migrator = createMigrator(db, schema);
      const scoped = schema ? db.withSchema(schema) : db;
      const stamp = new Date().toISOString();
      const common = { name: 'Fixture', created_at: stamp, updated_at: stamp };
      const client = { ...common, type: 'oauth_grant', user_id: 'fixture' } as const;
      const ids = ['active16', 'pending16', 'blocked16', 'key16'];
      const rows = scoped.selectFrom('credentials').selectAll().where('id', 'in', ids).orderBy('id');

      assert.equal((await migrator.migrateTo('015_login_confirmation')).error, undefined);

      try {
        await scoped
          .insertInto('credentials')
          .values([
            { ...client, id: 'active16', client_id: 'active', status: 'active' },
            { ...client, id: 'pending16', client_id: 'waiting', status: 'pending' },
            { ...client, id: 'blocked16', client_id: 'blocked', status: 'revoked' },
            { ...common, id: 'key16', type: 'api_key', key_hash: 'key16', status: 'active' },
          ])
          .execute();
        await scoped
          .insertInto('credential_clients')
          .values({ credential_id: 'pending16', user_id: 'fixture', client_id: 'alias' })
          .execute();
        const before = await rows.execute();
        assert.equal(before.length, 4);
        assert.ok(before.every((row) => 'remember_app' in row && row.remember_app === 0));
        const survivors = before.filter(({ status }) => status !== 'pending');

        assert.equal((await migrator.migrateTo('016_clients_without_approval')).error, undefined);

        const after = await rows.execute();
        assert.equal(after.length, 3);
        assert.ok(after.every((row) => !('remember_app' in row)));
        assert.deepEqual(
          after.map((row) => ({ ...row, remember_app: 0 })),
          survivors,
        );
        assert.deepEqual(
          await scoped.selectFrom('credential_clients').selectAll().where('credential_id', '=', 'pending16').execute(),
          [],
        );

        assert.equal((await migrator.migrateDown()).error, undefined);

        const restored = await rows.execute();
        assert.deepEqual(restored, survivors);
        assert.ok(restored.every((row) => 'remember_app' in row && row.remember_app === 0));
      } finally {
        await scoped.deleteFrom('credentials').where('id', 'in', ids).execute();
        await migrateToLatest(db, schema);
      }
    });

    test('016 deletes the auto_approval setting, keeps other settings and does not restore it on rollback', async () => {
      const migrator = createMigrator(db, schema);
      const scoped = schema ? db.withSchema(schema) : db;
      const stamp = new Date().toISOString();
      const names = ['auto_approval', 'kept16'];
      const rows = scoped.selectFrom('settings').select('name').where('name', 'in', names).orderBy('name');

      assert.equal((await migrator.migrateTo('015_login_confirmation')).error, undefined);

      try {
        await scoped
          .insertInto('settings')
          .values([
            { name: 'auto_approval', value: JSON.stringify({ ownerUserId: 'owner', mcpIds: null }), updated_at: stamp },
            { name: 'kept16', value: JSON.stringify({ kept: true }), updated_at: stamp },
          ])
          .execute();
        assert.deepEqual(await rows.execute(), [{ name: 'auto_approval' }, { name: 'kept16' }]);

        assert.equal((await migrator.migrateTo('016_clients_without_approval')).error, undefined);

        assert.deepEqual(await rows.execute(), [{ name: 'kept16' }]);

        assert.equal((await migrator.migrateDown()).error, undefined);

        assert.deepEqual(await rows.execute(), [{ name: 'kept16' }]);
      } finally {
        await scoped.deleteFrom('settings').where('name', 'in', names).execute();
        await migrateToLatest(db, schema);
      }
    });

    test('migrates all the way up, all the way down, and up again', async () => {
      const migrator = createMigrator(db, schema);
      const up = await migrator.getMigrations();
      assert.ok(up.length > 0 && up.every((migration) => migration.executedAt));
      for (const migration of up) {
        const { error } = await migrator.migrateDown();
        if (error !== undefined) {
          throw error;
        }
        assert.ok(migration.executedAt);
      }
      const tables = await db.introspection.getTables();
      assert.ok(!tables.some((table) => table.schema === schema && ['relays', 'pairing_tokens'].includes(table.name)));
      await migrateToLatest(db, schema);
      assert.deepEqual(await relays.list(), []);
    });

    test('upgrades 005 data without expanding legacy grants to future tools', async () => {
      const migrator = createMigrator(db, schema);
      const down = await migrator.migrateTo('005_users');
      assert.equal(down.error, undefined);
      const scoped = schema ? db.withSchema(schema) : db;
      const stamp = now.toISOString();
      const times = { created_at: stamp, updated_at: stamp };
      await relays.create({ id: 'rly_legacy', name: 'legacy' });
      await scoped
        .insertInto('mcps')
        .values({ id: 'mcp_legacy', relay_id: 'rly_legacy', name: 'files', exposed: 1, log_inputs: 0, ...times })
        .execute();
      await scoped
        .insertInto('tools')
        .values({
          id: 'tol_legacy',
          mcp_id: 'mcp_legacy',
          name: 'read',
          definition: JSON.stringify({ name: 'read', inputSchema: { type: 'object' } }),
          ...times,
        })
        .execute();
      await scoped
        .insertInto('users')
        .values({ id: 'usr_legacy', email: 'legacy@example.com', ...times })
        .execute();
      await scoped.insertInto('user_mcps').values({ user_id: 'usr_legacy', mcp_id: 'mcp_legacy' }).execute();
      await scoped
        .insertInto('credentials')
        .values([
          {
            id: 'crd_legacy_key',
            type: 'api_key',
            name: 'legacy key',
            status: 'active',
            key_hash: 'legacy-hash',
            expires_at: '2099-01-01T00:00:00.000Z',
            ...times,
          },
          {
            id: 'crd_legacy_client',
            type: 'oauth_grant',
            name: 'legacy client',
            status: 'active',
            user_id: 'workos_legacy',
            user_email: 'legacy@example.com',
            client_id: 'legacy-client',
            ...times,
          },
        ])
        .execute();
      for (const credential_id of ['crd_legacy_key', 'crd_legacy_client']) {
        await scoped
          .insertInto('credential_mcps')
          .values({ credential_id, mcp_id: 'mcp_legacy', include_future_tools: 0 })
          .execute();
        await scoped.insertInto('credential_tools').values({ credential_id, tool_id: 'tol_legacy' }).execute();
      }
      try {
        await migrateToLatest(db, schema);
        for (const id of ['crd_legacy_key', 'crd_legacy_client']) {
          assert.equal((await credentials.findById(id))?.lastUsedAt, null);
        }
        const users = new UserRepository(scoped);
        const expected = [{ mcpId: 'mcp_legacy', includeFutureTools: false, toolIds: ['tol_legacy'] }];
        assert.deepEqual((await users.findById('usr_legacy'))?.access, expected);
        assert.deepEqual((await credentials.findByKeyHash('legacy-hash'))?.access, expected);
        assert.deepEqual(
          (await credentials.findById((await credentials.findClient('workos_legacy', 'legacy-client'))!.id))?.access,
          expected,
        );
        await users.link('usr_legacy', 'workos_legacy', null, null);
        await mcps.saveReported('rly_legacy', 'files', [{ name: 'later', inputSchema: { type: 'object' } }]);
        for (const id of ['crd_legacy_key', 'crd_legacy_client']) {
          assert.deepEqual((await credentials.callAccess(id, 'mcp_legacy', false))?.allowedToolNames, ['read']);
        }
        const rollback = await migrator.migrateTo('005_users');
        assert.equal(rollback.error, undefined);
        assert.equal(
          (await scoped.selectFrom('user_mcps').where('user_id', '=', 'usr_legacy').select('mcp_id').executeTakeFirst())
            ?.mcp_id,
          'mcp_legacy',
        );
      } finally {
        await migrateToLatest(db, schema);
        await scoped.deleteFrom('credentials').where('id', 'in', ['crd_legacy_key', 'crd_legacy_client']).execute();
        await scoped.deleteFrom('users').where('id', '=', 'usr_legacy').execute();
        await relays.delete('rly_legacy');
      }
    });

    test('adds and rolls back the disconnect cutoff without changing existing clients', async () => {
      const migrator = createMigrator(db, schema);
      const scoped = schema ? db.withSchema(schema) : db;
      const id = 'crd_before_disconnect';
      const stamp = '2026-01-01T00:00:00.000Z';
      assert.equal((await migrator.migrateTo('007_credential_last_used')).error, undefined);
      try {
        await scoped
          .insertInto('credentials')
          .values({
            id,
            name: 'Fixture',
            type: 'oauth_grant',
            status: 'active',
            user_id: 'user_fixture',
            client_id: 'client_fixture',
            redirect_uris: JSON.stringify(['https://app.example.com/callback']),
            created_at: stamp,
            updated_at: stamp,
            last_used_at: stamp,
          })
          .execute();
        assert.equal((await migrator.migrateUp()).error, undefined);
        const saved = await credentials.findClient('user_fixture', 'client_fixture');
        assert.deepEqual(
          [saved?.disconnectedAt, saved?.lastUsedAt, saved?.rememberApp, saved?.status],
          [null, stamp, true, 'active'],
        );
        await scoped.updateTable('credentials').set({ disconnected_at: stamp }).where('id', '=', id).execute();
        assert.equal((await migrator.migrateDown()).error, undefined);
        assert.equal(
          (await scoped.selectFrom('credentials').select('id').where('id', '=', id).executeTakeFirst())?.id,
          id,
        );
        await assert.rejects(scoped.selectFrom('credentials').select('disconnected_at').where('id', '=', id).execute());
        assert.equal((await migrator.migrateUp()).error, undefined);
        assert.equal((await credentials.findClient('user_fixture', 'client_fixture'))?.disconnectedAt, null);
      } finally {
        await migrateToLatest(db, schema);
        await scoped.deleteFrom('credentials').where('id', '=', id).execute();
      }
    });

    test('012 disconnects active and pending OAuth clients only and never rolls cutoffs back', async () => {
      const migrator = createMigrator(db, schema);
      const scoped = schema ? db.withSchema(schema) : db;
      const stamp = '2026-01-01T00:00:00.000Z';
      const common = { name: 'Fixture', created_at: stamp, updated_at: stamp };
      const client = { ...common, type: 'oauth_grant', user_id: 'person' } as const;
      const ids = ['active', 'pending', 'blocked', 'script'];

      assert.equal((await migrator.migrateTo('011_oauth')).error, undefined);
      try {
        await scoped
          .insertInto('credentials')
          .values([
            { ...client, id: 'active', client_id: 'one', status: 'active', disconnected_at: stamp },
            { ...client, id: 'pending', client_id: 'two', status: 'pending' },
            { ...client, id: 'blocked', client_id: 'three', status: 'revoked', disconnected_at: stamp },
            { ...common, id: 'script', type: 'api_key', status: 'active', key_hash: 'fixture' },
          ])
          .execute();

        const rows = scoped.selectFrom('credentials').selectAll().where('id', 'in', ids).orderBy('id');
        const before = await rows.execute();
        const started = new Date().toISOString();

        assert.equal((await migrator.migrateTo('015_login_confirmation')).error, undefined);

        const after = await rows.execute();
        const cutoff = after[0]?.disconnected_at;
        assert.ok(cutoff && cutoff >= started && cutoff <= new Date().toISOString());
        assert.deepEqual(
          after,
          before.map((row) => {
            if (row.id === 'active' || row.id === 'pending') {
              return { ...row, disconnected_at: cutoff };
            }

            return row;
          }),
        );

        assert.equal((await migrator.migrateTo('011_oauth')).error, undefined);
        assert.deepEqual(await rows.execute(), after);
      } finally {
        await scoped.deleteFrom('credentials').where('id', 'in', ids).execute();
        await migrateToLatest(db, schema);
      }
    });

    test('adds and rolls back roles without dropping users or their memberships', async () => {
      const migrator = createMigrator(db, schema);
      const scoped = schema ? db.withSchema(schema) : db;
      const stamp = '2026-01-01T00:00:00.000Z';
      const user = { id: 'usr_before_roles', email: 'before-roles@example.com', created_at: stamp, updated_at: stamp };
      const group = { id: 'agr_before_roles', name: 'Before roles', created_at: stamp, updated_at: stamp };
      // "access group" is the old name of "MCP tool group" (BE-90). This test runs on the pre-010 schema.
      const historical = scoped as unknown as Kysely<
        Database & {
          access_groups: Database['mcp_tool_groups'];
          user_access_groups: { user_id: string; access_group_id: string };
        }
      >;
      const membership = { user_id: user.id, access_group_id: group.id };
      assert.equal((await migrator.migrateTo('008_credential_disconnected_at')).error, undefined);
      try {
        await scoped.insertInto('users').values(user).execute();
        await historical.insertInto('access_groups').values(group).execute();
        await historical.insertInto('user_access_groups').values(membership).execute();
        assert.equal((await migrator.migrateUp()).error, undefined);
        assert.deepEqual(
          await scoped.selectFrom('users').select('role_id').where('id', '=', user.id).executeTakeFirst(),
          { role_id: null },
        );
        await scoped
          .insertInto('roles')
          .values({ id: 'rol_fixture', name: 'Fixture', created_at: stamp, updated_at: stamp })
          .execute();
        await scoped.insertInto('role_actions').values({ role_id: 'rol_fixture', action: 'future.read' }).execute();
        await scoped.updateTable('users').set({ role_id: 'rol_fixture' }).where('id', '=', user.id).execute();
        await assert.rejects(scoped.deleteFrom('roles').where('id', '=', 'rol_fixture').execute());
        const rollback = await migrator.migrateDown();
        assert.equal(rollback.error, undefined);
        await assert.rejects(scoped.selectFrom('users').select('role_id').execute());
        assert.deepEqual(
          await scoped
            .selectFrom('users')
            .select(['id', 'email', 'created_at', 'updated_at'])
            .where('id', '=', user.id)
            .executeTakeFirst(),
          user,
        );
        assert.deepEqual(
          await historical
            .selectFrom('user_access_groups')
            .selectAll()
            .where('user_id', '=', user.id)
            .executeTakeFirst(),
          membership,
        );
      } finally {
        await migrateToLatest(db, schema);
        await scoped.deleteFrom('users').where('id', '=', user.id).execute();
        await scoped.deleteFrom('mcp_tool_groups').where('id', '=', group.id).execute();
      }
    });

    test('listEnabledHostnames returns only the addresses of enabled links', async () => {
      const scoped = schema ? db.withSchema(schema) : db;
      const times = { created_at: now.toISOString(), updated_at: now.toISOString() };
      const rows = [
        { id: 'listing_on_b', name: 'listing-on-b', link_hostname: 'mcp-listing-b.example.com', link_enabled: 1 },
        { id: 'listing_on_a', name: 'listing-on-a', link_hostname: 'mcp-listing-a.example.com', link_enabled: 1 },
        { id: 'listing_off', name: 'listing-off', link_hostname: 'mcp-listing-off.example.com', link_enabled: 0 },
        { id: 'listing_none', name: 'listing-none', link_hostname: null, link_enabled: 0 },
      ].map((row) => ({ ...row, ...times }));

      try {
        await scoped.insertInto('mcp_tool_groups').values(rows).execute();

        const hostnames = await new McpToolGroupRepository(scoped).listEnabledHostnames();

        assert.deepEqual(
          hostnames.filter((hostname) => hostname.startsWith('mcp-listing-')),
          ['mcp-listing-a.example.com', 'mcp-listing-b.example.com'],
        );
      } finally {
        await scoped
          .deleteFrom('mcp_tool_groups')
          .where(
            'id',
            'in',
            rows.map(({ id }) => id),
          )
          .execute();
      }
    });

    test('groupCallAccess intersects link tools with direct and inherited grants by tool ID', async () => {
      const scoped = schema ? db.withSchema(schema) : db;
      const hostnames = new McpHostnames(settings, { find: async () => null });
      const groups = new McpToolGroupService(scoped, pino({ level: 'silent' }), hostnames, noAddresses);
      const unlimited = { unlimited: true } as const;
      const relay = await relays.create({ id: 'rly_link', name: 'link' });
      await mcps.saveReported(
        relay.id,
        'linked',
        ['a', 'b', 'c', 'd'].map((name) => ({
          name,
          inputSchema: { type: 'object' as const },
        })),
      );

      const mcpId = (await mcps.list()).find(({ name }) => name === 'linked')!.id;
      const tools = await mcps.listTools(mcpId);
      const grant = (names: string[]): { mcpId: string; includeFutureTools: boolean; toolIds: string[] }[] => [
        {
          mcpId,
          includeFutureTools: false,
          toolIds: tools.filter(({ name }) => names.includes(name)).map(({ id }) => id),
        },
      ];
      const link = await groups.create({ name: 'linked-tools', access: grant(['a', 'b', 'c']) }, 'fixture', unlimited);
      const other = await groups.create({ name: 'other-tools', access: grant(['b']) }, 'fixture', unlimited);
      const key = await credentials.createApiKey(
        {
          name: 'link-test',
          keyHash: 'link-hash',
          keyHint: 'test',
          expiresAt: '2099-01-01T00:00:00.000Z',
          access: grant(['a', 'd']),
          mcpToolGroupIds: [other.id],
        },
        unlimited,
      );

      try {
        const hostname = 'linked-tools.example.com';
        const disabled = await credentials.groupCallAccess(key.id, link.id, hostname);
        assert.equal(disabled?.linkId, null);
        assert.equal(disabled?.members.size, 0);
        await scoped
          .updateTable('mcp_tool_groups')
          .set({ link_hostname: hostname, link_enabled: 1 })
          .where('id', '=', link.id)
          .execute();

        const access = await credentials.groupCallAccess(key.id, link.id, hostname);

        assert.deepEqual([...access!.members.get('linked')!.tools].sort(), ['a', 'b']);
        assert.equal(access!.members.get('linked')!.mcpId, mcpId);
      } finally {
        await credentials.delete(key.id);
        await groups.delete(other.id, 'cleanup');
        await groups.delete(link.id, 'cleanup');
        await relays.delete(relay.id);
      }
    });

    test('group admission is atomic and linked users never inherit client tools', async () => {
      const scoped = schema ? db.withSchema(schema) : db;
      const hostnames = new McpHostnames(settings, { find: async () => null });
      const groups = new McpToolGroupService(scoped, pino({ level: 'silent' }), hostnames, noAddresses);
      const relay = await relays.create({ id: 'rly_consent', name: 'consent' });
      await mcps.saveReported(relay.id, 'consent', [{ name: 'read', inputSchema: { type: 'object' } }]);
      const mcpId = (await mcps.list()).find(({ name }) => name === 'consent')!.id;
      const access = [{ mcpId, includeFutureTools: false, toolIds: (await mcps.listTools(mcpId)).map(({ id }) => id) }];
      const group = await groups.create({ name: 'consent', access }, 'fixture', { unlimited: true });
      const hostname = 'mcp-consent.example.com';
      const link = { groupId: group.id, hostname };
      const input = {
        userId: 'consent-account',
        clientId: 'consent-app',
        name: 'app',
        userEmail: 'consent@example.com',
        requestedMcpId: null,
        redirectUris: [],
      };

      try {
        assert.equal(await credentials.admitGroup(input, null, link), 'blocked');
        assert.equal(await credentials.findClient(input.userId, input.clientId), null);
        await scoped
          .updateTable('mcp_tool_groups')
          .set({ link_enabled: 1, link_hostname: hostname })
          .where('id', '=', group.id)
          .execute();
        assert.equal((await mcps.findTarget(hostname))?.id, group.id);
        assert.deepEqual(
          (await credentials.groupConsentTools(group.id)).map(({ name }) => name),
          ['read'],
        );

        const client = await credentials.admitGroup(input, null, link);
        assert.ok(typeof client !== 'string');
        assert.equal(client.requestedMcpId, null);
        assert.equal(await credentials.admitGroup(input, client.id, link), 'unchanged');
        const own = await credentials.groupCallAccess(client.id, group.id, hostname, false);
        assert.deepEqual([...own!.members.get('consent')!.tools], ['read']);

        await checkLinkedGroupAccess(scoped, client, group.id, hostname);
      } finally {
        await scoped.deleteFrom('users').where('id', '=', 'usr_consent').execute();
        const client = await credentials.findClient(input.userId, input.clientId);
        if (client) {
          await credentials.delete(client.id);
        }

        await groups.delete(group.id, 'cleanup');
        await relays.delete(relay.id);
      }
    });

    test('callAccess uses client groups until linking and admission cannot broaden a group grant', async () => {
      const scoped = schema ? db.withSchema(schema) : db;
      const hostnames = new McpHostnames(settings, { find: async () => null });
      const groups = new McpToolGroupService(scoped, pino({ level: 'silent' }), hostnames, noAddresses);
      const unlimited = { unlimited: true } as const;
      const relay = await relays.create({ id: 'rly_client_group', name: 'client-group' });
      await mcps.saveReported(relay.id, 'client-group', [
        { name: 'read', inputSchema: { type: 'object' } },
        { name: 'write', inputSchema: { type: 'object' } },
      ]);

      const mcpId = (await mcps.list()).find(({ name }) => name === 'client-group')!.id;
      const [read, write] = await mcps.listTools(mcpId);
      const access = [{ mcpId, includeFutureTools: false, toolIds: [read!.id] }];
      const group = await groups.create({ name: 'client-readers', access }, 'fixture', unlimited);
      const userId = 'group-account';
      const { id } = await credentials.createPendingClient({
        name: 'group-client',
        userId,
        userEmail: null,
        clientId: 'group-app',
        redirectUris: [],
        requestedMcpId: mcpId,
      });

      try {
        await credentials.update(id, { status: 'active', mcpToolGroupIds: [group.id] }, unlimited);
        assert.equal(await credentials.admit(id, { mcpId, toolIds: [write!.id] }), null);
        for (const isOwner of [true, false]) {
          const result = await credentials.callAccess(id, mcpId, isOwner);
          assert.ok(result?.hasCredentialMcpGrant);
          assert.deepEqual(result.allowedToolNames, ['read']);
        }

        const stamp = now.toISOString();
        await scoped
          .insertInto('users')
          .values({
            id: 'usr_group_client',
            email: 'group@example.com',
            login_user_id: userId,
            created_at: stamp,
            updated_at: stamp,
          })
          .execute();
        const linked = await credentials.callAccess(id, mcpId, false);
        assert.equal(linked?.listedId, 'usr_group_client');
        assert.ok(!linked?.hasCredentialMcpGrant);
        assert.deepEqual(linked?.allowedToolNames, []);
        await assert.rejects(credentials.update(id, { mcpToolGroupIds: [] }, unlimited), {
          code: 'client_follows_user',
        });
      } finally {
        await scoped.deleteFrom('users').where('id', '=', 'usr_group_client').execute();
        await credentials.delete(id);
        await groups.delete(group.id, 'cleanup');
        await relays.delete(relay.id);
      }
    });

    test('renames MCP tool groups and saved actions in both directions without changing assigned access', async () => {
      const migrator = createMigrator(db, schema);
      const scoped = schema ? db.withSchema(schema) : db;
      const hostnames = new McpHostnames(settings, { find: async () => null });
      const groups = new McpToolGroupService(scoped, pino({ level: 'silent' }), hostnames, noAddresses);
      const users = new UserRepository(scoped);
      const roles = new RoleService(scoped, pino({ level: 'silent' }));
      const unlimited = { unlimited: true } as const;
      const relay = await relays.create({ id: 'rly_group_rename', name: 'group-rename' });
      await mcps.saveReported(relay.id, 'group-rename', [
        { name: 'direct', inputSchema: { type: 'object' } },
        { name: 'inherited', inputSchema: { type: 'object' } },
      ]);
      const mcp = (await mcps.list()).find(({ name }) => name === 'group-rename')!;
      const [direct, inherited] = await mcps.listTools(mcp.id);
      const directAccess = [{ mcpId: mcp.id, includeFutureTools: false, toolIds: [direct!.id] }];
      const groupAccess = [{ mcpId: mcp.id, includeFutureTools: true, toolIds: [inherited!.id] }];
      const group = await groups.create({ name: 'rename-group', access: groupAccess }, 'fixture', unlimited);
      const role = await roles.create(
        { name: 'rename-role', actions: ['mcp_tool_groups.manage', 'mcp_tool_groups.read', 'users.read'] },
        unlimited,
        'fixture',
      );
      const user = (await users.create(
        'rename@example.com',
        { access: directAccess, mcpToolGroupIds: [group.id] },
        null,
        unlimited,
      ))!;
      await scoped.updateTable('users').set({ role_id: role.id }).where('id', '=', user.id).execute();
      const assignedUser = await users.findById(user.id);
      const key = await credentials.createApiKey(
        {
          name: 'rename-key',
          keyHash: 'rename-hash',
          keyHint: 'test',
          expiresAt: '2099-01-01T00:00:00.000Z',
          access: directAccess,
          mcpToolGroupIds: [group.id],
        },
        unlimited,
      );

      // "access group" is the old name of "MCP tool group" (BE-90); read the actual schema of migration 009.
      const historical = scoped as unknown as Kysely<
        Database & {
          access_groups: Database['mcp_tool_groups'];
          access_group_mcps: { access_group_id: string; mcp_id: string; include_future_tools: number };
          access_group_tools: { access_group_id: string; tool_id: string };
          user_access_groups: { user_id: string; access_group_id: string };
          credential_access_groups: { credential_id: string; access_group_id: string };
        }
      >;
      try {
        const down = await migrator.migrateTo('009_roles');
        assert.equal(down.error, undefined);
        assert.equal(
          (await historical.selectFrom('access_groups').select('name').where('id', '=', group.id).executeTakeFirst())
            ?.name,
          'rename-group',
        );
        assert.deepEqual(
          await historical
            .selectFrom('access_group_mcps')
            .selectAll()
            .where('access_group_id', '=', group.id)
            .executeTakeFirst(),
          { access_group_id: group.id, mcp_id: mcp.id, include_future_tools: 1 },
        );
        assert.deepEqual(
          await historical
            .selectFrom('access_group_tools')
            .selectAll()
            .where('access_group_id', '=', group.id)
            .executeTakeFirst(),
          { access_group_id: group.id, tool_id: inherited!.id },
        );
        assert.deepEqual(
          await historical
            .selectFrom('user_access_groups')
            .selectAll()
            .where('user_id', '=', user.id)
            .executeTakeFirst(),
          { user_id: user.id, access_group_id: group.id },
        );
        assert.deepEqual(
          await historical
            .selectFrom('credential_access_groups')
            .selectAll()
            .where('credential_id', '=', key.id)
            .executeTakeFirst(),
          { credential_id: key.id, access_group_id: group.id },
        );
        assert.deepEqual(
          (
            await historical
              .selectFrom('role_actions')
              .select('action')
              .where('role_id', '=', role.id)
              .orderBy('action')
              .execute()
          ).map(({ action }) => action),
          ['access_groups.manage', 'access_groups.read', 'users.read'],
        );
        await assert.rejects(
          historical
            .insertInto('user_access_groups')
            .values({ user_id: user.id, access_group_id: 'agr_missing' })
            .execute(),
        );

        await migrateToLatest(db, schema);
        assert.deepEqual(await groups.get(group.id), { ...group, userCount: 1, apiKeyCount: 1 });
        assert.deepEqual(await users.findById(user.id), assignedUser);
        assert.deepEqual(await credentials.findById(key.id), key);
        assert.deepEqual(await roles.get(role.id), { ...role, userCount: 1 });
        await assert.rejects(
          scoped
            .insertInto('user_mcp_tool_groups')
            .values({ user_id: user.id, mcp_tool_group_id: 'agr_missing' })
            .execute(),
        );
      } finally {
        await migrateToLatest(db, schema);
        await scoped.deleteFrom('users').where('id', '=', user.id).execute();
        await scoped.deleteFrom('credentials').where('id', '=', key.id).execute();
        await groups.delete(group.id, 'cleanup');
        await roles.delete(role.id, unlimited, 'cleanup');
        await relays.delete(relay.id);
      }
    });

    test('an assignment racing a role edit compares the committed actions after locking', async () => {
      const scoped = schema ? db.withSchema(schema) : db;
      const logger = pino({ level: 'silent' });
      const roles = new RoleService(scoped, logger);
      const role = await roles.create({ name: 'race-role', actions: ['mcps.read'] }, { unlimited: true }, 'fixture');
      const stamp = '2026-01-01T00:00:00.000Z';
      await scoped
        .insertInto('users')
        .values({
          id: 'usr_role_race',
          email: 'role-race@example.com',
          created_at: stamp,
          updated_at: stamp,
        })
        .execute();
      const edited = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const attempted = Promise.withResolvers<string>();
      let actionInsert: PluginTransformQueryArgs['queryId'] | undefined;
      const editingDb = scoped.withPlugin({
        transformQuery({ node, queryId }) {
          if (node.kind === 'InsertQueryNode') {
            actionInsert = queryId;
          }
          return node;
        },
        async transformResult({ result, queryId }) {
          if (queryId === actionInsert) {
            edited.resolve();
            await release.promise;
          }
          return result;
        },
      });
      const editing = new RoleService(editingDb, logger).update(
        role.id,
        { actions: ['mcps.manage'] },
        { unlimited: true },
        'edit',
      );
      let assigned: Promise<void> | undefined;
      try {
        await Promise.race([
          edited.promise,
          editing.then(() => assert.fail('Role edit never reached its action write')),
        ]);
        if (schema) {
          await assert.rejects(
            scoped.selectFrom('roles').select('id').where('id', '=', role.id).forUpdate().noWait().executeTakeFirst(),
            { code: '55P03' },
          );
        }
        const assignmentRoles = new RoleService(scoped, logger);
        const users = new UserRepository(scoped);
        assigned = assert.rejects(
          users.assignRole('usr_role_race', role.id, async (tx, oldRoleId) => {
            const instrumented = tx.withPlugin({
              transformQuery({ node }) {
                attempted.resolve(node.kind);
                return node;
              },
              transformResult: async ({ result }) => result,
            });
            await assignmentRoles.checkUserRoles(
              instrumented,
              {
                unlimited: false,
                listedUserId: 'usr_delegate',
                actions: ['roles.assign', 'roles.read', 'mcps.read'],
              },
              oldRoleId,
              role.id,
            );
          }),
          { status: 403, code: 'action_not_held' },
        );
        if (schema) {
          assert.equal(
            await Promise.race([attempted.promise, assigned.then(() => 'finished early')]),
            'UpdateQueryNode',
          );
        }
      } finally {
        release.resolve();
        await Promise.all([editing, assigned]);
      }
      assert.equal(
        (await scoped.selectFrom('users').select('role_id').where('id', '=', 'usr_role_race').executeTakeFirst())
          ?.role_id,
        null,
      );
      assert.deepEqual((await roles.get(role.id)).actions, ['mcps.manage']);
    });

    test('creates, finds, lists by name, pairs, and deletes Relays', async () => {
      const relay = await relays.create({ id: 'relay-1', name: 'office' });
      const depot = await relays.create({ id: 'relay-4', name: 'depot' });
      assert.deepEqual(relay, {
        id: 'relay-1',
        name: 'office',
        publicKey: null,
        pairedAt: null,
        createdAt: relay.createdAt,
        updatedAt: relay.createdAt,
      });
      assert.equal(new Date(relay.createdAt).toISOString(), relay.createdAt);
      assert.deepEqual(await relays.findById(relay.id), relay);
      assert.deepEqual(await relays.list(), [depot, relay]);
      await assert.rejects(relays.create({ id: 'duplicate', name: 'office' }));
      const invalidKey = { ...publicKey, d: 'not-a-public-field' };
      await assert.rejects(relays.setPublicKey(relay.id, invalidKey));
      assert.deepEqual(await relays.findById(relay.id), relay);
      const paired = await relays.setPublicKey(relay.id, publicKey);
      assert.ok(paired?.pairedAt);
      assert.equal(paired.pairedAt, paired.updatedAt);
      assert.deepEqual(paired.publicKey, publicKey);
      assert.deepEqual(await relays.findById(relay.id), paired);
      assert.equal(await relays.delete(relay.id), true);
      assert.equal(await relays.findById(relay.id), null);
      assert.equal(await relays.setPublicKey(relay.id, publicKey), null);
      assert.equal(await relays.delete(relay.id), false);
    });

    test('consumes a valid hash once across 20 concurrent calls', async () => {
      const relay = await relays.create({ id: 'relay-2', name: 'lab' });
      await tokens.create({ id: 'pair-1', relayId: relay.id, tokenHash: 'hash-1', expiresAt: later });
      await assert.rejects(
        tokens.create({ id: 'duplicate', relayId: relay.id, tokenHash: 'hash-1', expiresAt: later }),
      );
      const results = await Promise.all(Array.from({ length: 20 }, () => tokens.use('hash-1', now)));
      assert.deepEqual(
        results.filter((result) => result !== null),
        [relay.id],
      );
      assert.equal(await tokens.use('hash-1', now), null);
      assert.equal(await tokens.use('unknown-hash', now), null);
      await tokens.create({ id: 'pair-2', relayId: relay.id, tokenHash: 'hash-2', expiresAt: now });
      assert.equal(await tokens.use('hash-2', now), null);
      assert.equal(await tokens.use('hash-2', later), null);
    });

    test('enforces the Relay foreign key and cascades token deletion', async () => {
      const input = { id: 'pair-3', relayId: 'relay-3', tokenHash: 'hash-3', expiresAt: later };
      await assert.rejects(tokens.create(input));
      await relays.create({ id: input.relayId, name: 'remote' });
      await tokens.create(input);
      await relays.delete(input.relayId);
      assert.equal(await tokens.use(input.tokenHash, now), null);
    });

    test('saves settings, and replaces them', async () => {
      assert.equal(await settings.isEmpty(), true);
      await settings.save('hub', { a: 1 });
      await settings.save('hub', { a: 2, text: 'hé' });
      assert.deepEqual(await settings.find('hub'), { a: 2, text: 'hé' });
      assert.equal(await settings.delete('hub'), true);
      assert.equal(await settings.delete('hub'), false);
    });

    test('saves reported tools, and gives new ones only to credentials with future tools', async () => {
      await relays.create({ id: 'relay-5', name: 'tools' });
      const tool = (name: string): ReportedToolDefinition => ({ name, inputSchema: { type: 'object' as const } });
      assert.deepEqual(await mcps.saveReported('relay-5', 'files', [tool('read'), tool('write')]), []);
      const [mcp] = await mcps.list();
      const [read, write] = await mcps.listTools(mcp!.id);
      const key = (name: string, includeFutureTools: boolean): Promise<Credential> =>
        credentials.createApiKey(
          {
            name,
            keyHash: name,
            keyHint: 'abcd',
            expiresAt: later.toISOString(),
            access: [{ mcpId: mcp!.id, includeFutureTools, toolIds: [read!.id] }],
          },
          { unlimited: true },
        );
      const [normal, future] = [await key('normal', false), await key('future', true)];
      const [erase] = await mcps.saveReported('relay-5', 'files', [tool('read'), tool('erase')]);
      assert.deepEqual([erase!.name, erase!.review], ['erase', 'new']);
      const toolIds = async (id: string): Promise<string[]> =>
        (await credentials.findById(id))!.access[0]!.toolIds.sort();
      assert.deepEqual(await toolIds(normal.id), [read!.id]);
      assert.deepEqual(await toolIds(future.id), [read!.id, erase!.id].sort());
      assert.deepEqual(await mcps.saveReported('relay-5', 'files', []), []);
      assert.equal((await mcps.listTools(mcp!.id)).length, 3, 'an offline MCP keeps its tools');
      assert.equal((await mcps.markToolReviewed(erase!.id))!.review, 'reviewed');

      await credentials.update(
        normal.id,
        {
          access: [{ mcpId: mcp!.id, includeFutureTools: false, toolIds: [write!.id] }],
        },
        { unlimited: true },
      );
      assert.deepEqual(await toolIds(normal.id), [write!.id]);
      assert.equal((await mcps.update(mcp!.id, { hostname: 'a.example.com', exposed: true }))!.exposed, true);
      assert.equal((await mcps.findByHostname('a.example.com'))!.id, mcp!.id);
      await relays.delete('relay-5');
      assert.deepEqual((await credentials.findById(normal.id))!.access, []);
      assert.deepEqual(await mcps.listTools(), []);
    });

    test('an activation already in flight cannot undo an API key revocation', async (t) => {
      const scoped = schema ? db.withSchema(schema) : db;
      const repo = new CredentialRepository(scoped);
      const key = await repo.createApiKey(
        {
          name: 'revocation-race',
          keyHash: 'revocation-fixture',
          keyHint: 'fixture',
          access: [],
          expiresAt: later.toISOString(),
        },
        { unlimited: true },
      );
      const service = new CredentialService({
        credentials: repo,
        db: scoped,
        logger: pino({ level: 'silent' }),
        hubSettings: {} as CredentialServiceOptions['hubSettings'],
      });
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const update = repo.update.bind(repo);
      t.mock.method(
        repo,
        'update',
        async (...args: Parameters<CredentialRepository['update']>): ReturnType<CredentialRepository['update']> => {
          if (args[1].status === 'active') {
            entered.resolve();
            await release.promise;
          }
          return update(...args);
        },
      );
      const activation = service.update('api_key', key.id, { status: 'active' }, { unlimited: true });
      const rejected = assert.rejects(activation, {
        status: 409,
        code: 'api_key_revoked',
        message: 'A revoked API key cannot be used again. Create a new one.',
      });
      try {
        await Promise.race([entered.promise, rejected.then(() => assert.fail('Activation never reached the save.'))]);
        assert.equal(
          (await service.update('api_key', key.id, { status: 'revoked' }, { unlimited: true })).status,
          'revoked',
        );
      } finally {
        release.resolve();
      }
      await rejected;
      assert.equal((await repo.findById(key.id))?.status, 'revoked');
    });

    test('a planned rotation cannot overwrite the winner, and repeating the winner is harmless', async (t) => {
      const scoped = schema ? db.withSchema(schema) : db;
      const { service, repo, connections } = await relayRaceService(t, scoped);
      const { id } = await service.create('rotation-race');
      const [initial, winner, stale, paired] = await Promise.all([
        createKeyPair(),
        createKeyPair(),
        createKeyPair(),
        createKeyPair(),
      ]);
      await repo.setPublicKey(id, initial.publicKey);
      const disconnect = t.mock.method(connections, 'disconnect');
      const save = repo.setPublicKey.bind(repo);
      let pause: ((key: PublicKey) => Promise<void>) | undefined;
      t.mock.method(
        repo,
        'setPublicKey',
        async (...args: Parameters<RelayRepository['setPublicKey']>): ReturnType<RelayRepository['setPublicKey']> => {
          await pause?.(args[1]);
          return save(...args);
        },
      );
      const change = async (signer: KeyPair, key: PublicKey): Promise<void> =>
        service.changePublicKey(
          id,
          key,
          await signProof(signer, {
            issuer: id,
            audience: HUB_IDENTITY,
            purpose: 'change_key',
            newKey: key.x,
          }),
        );
      const refused = {
        status: 403,
        code: 'key_change_refused',
        message: 'The current key of the Relay did not sign this change.',
      };
      for (const mode of ['distinct', 'repeat', 'pairing'] as const) {
        await save(id, initial.publicKey);
        const before = disconnect.mock.callCount();
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const slowKey = mode === 'repeat' ? winner.publicKey : stale.publicKey;
        pause = async (key: PublicKey): Promise<void> => {
          if (key.x === slowKey.x) {
            pause = undefined;
            entered.resolve();
            await release.promise;
          }
        };
        const slow = change(initial, slowKey);
        const completed = mode === 'repeat' ? slow : assert.rejects(slow, refused);
        try {
          await Promise.race([entered.promise, completed.then(() => assert.fail('Rotation never reached the save.'))]);
          if (mode === 'pairing') {
            const { token } = await service.createPairingToken(id);
            await service.pair(token, paired.publicKey);
          } else {
            await change(initial, winner.publicKey);
          }
        } finally {
          release.resolve();
        }
        await completed;
        assert.deepEqual(
          (await repo.findById(id))?.publicKey,
          mode === 'pairing' ? paired.publicKey : winner.publicKey,
        );
        assert.equal(disconnect.mock.callCount(), before + 1);
      }
    });

    test('overlapping Relay creates report a name conflict and log only the winner', async (t) => {
      const scoped = schema ? db.withSchema(schema) : db;
      const { service, repo, events } = await relayRaceService(t, scoped);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const create = repo.create.bind(repo);
      let arrivals = 0;
      t.mock.method(
        repo,
        'create',
        async (...args: Parameters<RelayRepository['create']>): ReturnType<RelayRepository['create']> => {
          if (++arrivals === 2) {
            entered.resolve();
          }
          await release.promise;
          return create(...args);
        },
      );
      const attempted = Promise.allSettled([service.create('name-race'), service.create('name-race')]);
      await entered.promise;
      release.resolve();
      const results = await attempted;
      const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
      assert.deepEqual(
        [rejected?.reason.status, rejected?.reason.code, rejected?.reason.message],
        [409, 'relay_name_taken', 'A Relay named "name-race" already exists.'],
      );
      assert.equal(events.filter(({ event }) => event === 'relay_created').length, 1);
      const failed = new Error('database unavailable');
      t.mock.method(repo, 'create', () => Promise.reject(failed));
      await assert.rejects(service.create('other-name'), (error) => error === failed);
      assert.equal(events.filter(({ event }) => event === 'relay_created').length, 1);
    });

    test('PostgreSQL holds each parent lock before comparing access, then refuses the overlapping write', {
      skip: !schema,
    }, async () => {
      const scoped = db.withSchema(schema!);
      const logger = pino({ level: 'silent' });
      const hostnames = new McpHostnames(settings, { find: async () => null });
      const groups = new McpToolGroupService(scoped, logger, hostnames, noAddresses);
      const users = new UserRepository(scoped);
      const snapshot = await groups.create({ name: 'lock-snapshot' }, 'setup', { unlimited: true });
      const target = await groups.create({ name: 'lock-target' }, 'setup', { unlimited: true });
      await relays.create({ id: 'lock-relay', name: 'lock-relay' });
      await mcps.saveReported('lock-relay', 'lock-files', [{ name: 'read', inputSchema: { type: 'object' } }]);
      const mcp = (await mcps.list()).find(({ name }) => name === 'lock-files')!;
      const grant = [{ mcpId: mcp.id, includeFutureTools: true, toolIds: [] }];
      const user = (await users.create('lock@example.com', { mcpToolGroupIds: [snapshot.id] }, null, {
        unlimited: true,
      }))!;
      const key = await credentials.createApiKey(
        {
          name: 'lock-key',
          keyHash: 'lock-fixture',
          keyHint: 'fixture',
          expiresAt: later.toISOString(),
          access: [],
          mcpToolGroupIds: [snapshot.id],
        },
        { unlimited: true },
      );
      await assertAccessLock(scoped, 'mcp_tool_groups', target.id, (connection, winner) =>
        new McpToolGroupService(connection, logger, hostnames, noAddresses).update(
          target.id,
          { expectedAccess: [], access: winner ? grant : [] },
          'test',
          { unlimited: true },
        ),
      );
      assert.deepEqual((await groups.get(target.id)).access, grant);
      await assertAccessLock(scoped, 'users', user.id, (connection, winner) =>
        new UserRepository(connection).update(
          user.id,
          {
            expectedMcpToolGroupIds: [snapshot.id],
            mcpToolGroupIds: winner ? [target.id] : [],
          },
          async () => {},
          { unlimited: true },
        ),
      );
      assert.deepEqual((await users.findById(user.id))?.mcpToolGroupIds, [target.id]);
      await assertAccessLock(scoped, 'credentials', key.id, (connection, winner) =>
        new CredentialRepository(connection).update(
          key.id,
          {
            expectedMcpToolGroupIds: [snapshot.id],
            mcpToolGroupIds: winner ? [target.id] : [],
          },
          { unlimited: true },
        ),
      );
      assert.deepEqual((await credentials.findById(key.id))?.mcpToolGroupIds, [target.id]);
    });

    test('saves what the Hub created outside', async () => {
      const record = { type: 'dns_record', name: 'mcp-files.example.com' } as const;
      await external.save({ ...record, externalId: null });
      await external.save({ ...record, externalId: 'dns_1' });
      assert.deepEqual(await external.list(), [{ ...record, externalId: 'dns_1' }]);
      await external.delete(record);
      assert.deepEqual(await external.list(), []);
    });

    test('keeps one client for each user and client app', async () => {
      await relays.create({ id: 'relay-6', name: 'grants' });
      await mcps.saveReported('relay-6', 'db', []);
      const [mcp] = await mcps.list();
      const input = {
        name: 'Claude',
        userId: 'user_1',
        userEmail: 'a@example.com',
        clientId: 'client_1',
        redirectUris: ['https://claude.ai/callback'],
        requestedMcpId: mcp!.id,
      };
      const client = await credentials.createPendingClient(input);
      await assert.rejects(credentials.createPendingClient(input));
      assert.deepEqual(await credentials.findClient('user_1', 'client_1'), client);
      await credentials.update(client.id, { status: 'active' }, { unlimited: true });

      const admit = (): Promise<CredentialMetadata | null> =>
        credentials.admit(client.id, { mcpId: mcp!.id, toolIds: [] });
      await Promise.all([admit(), admit()]);
      const [remembered] = await credentials.listRegistrationCandidates('user_1');
      assert.deepEqual([remembered!.id, (await credentials.findById(remembered!.id))!.access.length], [client.id, 1]);
      await credentials.addRegistration(client.id, 'user_1', 'client_2');
      await credentials.addRegistration(client.id, 'user_1', 'client_2');
      assert.equal((await credentials.findClient('user_1', 'client_2'))!.id, client.id);
      assert.equal(await credentials.findClient('user_2', 'client_2'), null);
      await credentials.update(client.id, { status: 'revoked' }, { unlimited: true });
      assert.equal(await admit(), null);
      await relays.delete('relay-6');
      assert.equal((await credentials.findById(client.id))!.requestedMcpId, null);
    });
  });
}

test('enables WAL on a file-backed SQLite database', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-db-'));
  const db = openDatabase(join(dir, 'hub.sqlite'));
  t.after(async () => {
    try {
      await db.destroy();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const { rows } = await sql<{ journal_mode: string }>`pragma journal_mode`.execute(db);
  assert.equal(rows[0]?.journal_mode, 'wal');
});

test('rethrows the original SQLite error if a migration fails', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.destroy());
  await db.schema.createTable('relays').addColumn('id', 'text').execute();
  await assert.rejects(
    migrateToLatest(db),
    (error: unknown) =>
      error instanceof Sqlite.SqliteError && error.code === 'SQLITE_ERROR' && /already exists/.test(error.message),
  );
});

interface RelayRaceFixtures {
  service: RelayService;
  repo: RelayRepository;
  connections: RelayConnections;
  events: { event: string }[];
}

/** Uses real Relay storage and signing with an isolated identity for overlap tests. */
async function relayRaceService(t: TestContext, db: Kysely<Database>): Promise<RelayRaceFixtures> {
  const dir = await mkdtemp(join(tmpdir(), 'hub-relay-race-'));
  t.after(() => rm(dir, { recursive: true }));
  const identity = await HubIdentityStore.create(join(dir, 'identity.json'));
  const events: { event: string }[] = [];
  const logger = pino(
    {},
    {
      write: (line: string): void => {
        events.push(JSON.parse(line));
      },
    },
  );
  const repo = new RelayRepository(db);
  const connections = new RelayConnections({
    identity: () => identity.current,
    findPublicKey: async () => null,
    logger,
  });
  return {
    repo,
    connections,
    events,
    service: new RelayService({
      relays: repo,
      pairingTokens: new PairingTokenRepository(db),
      connections,
      identity,
      logger,
      addresses: {} as RelayServiceOptions['addresses'],
    }),
  };
}

/** Checks the same credential before linking, after linking and when owned by the Hub owner. */
async function checkLinkedGroupAccess(
  db: Kysely<Database>,
  client: CredentialMetadata,
  groupId: string,
  hostname: string,
): Promise<void> {
  const credentials = new CredentialRepository(db);
  const stamp = now.toISOString();
  assert.ok(client.userEmail);
  await db
    .insertInto('users')
    .values({
      id: 'usr_consent',
      email: client.userEmail,
      login_user_id: null,
      created_at: stamp,
      updated_at: stamp,
    })
    .execute();

  assert.ok((await credentials.groupCallAccess(client.id, groupId, hostname, false))?.requiresLink);
  await db.updateTable('users').set({ login_user_id: client.userId }).where('id', '=', 'usr_consent').execute();

  const listed = await credentials.groupCallAccess(client.id, groupId, hostname, false);
  assert.equal(listed?.listedId, 'usr_consent');
  assert.equal(listed?.members.get('consent')?.tools.size, 0);

  const owner = await credentials.groupCallAccess(client.id, groupId, hostname, true);
  assert.deepEqual([...owner!.members.get('consent')!.tools], ['read']);
}

type AccessParentTable = 'mcp_tool_groups' | 'users' | 'credentials';
type AccessWrite = (db: Kysely<Database>, winner: boolean) => Promise<unknown>;

/** Pauses the first writer at its first read and uses NOWAIT to prove it already owns the parent lock. */
async function assertAccessLock(
  db: Kysely<Database>,
  table: AccessParentTable,
  id: string,
  write: AccessWrite,
): Promise<void> {
  const compared = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const attempted = Promise.withResolvers<void>();
  let firstRead: Parameters<KyselyPlugin['transformQuery']>[0]['queryId'] | undefined;
  const first = write(
    db.withPlugin({
      transformQuery({ node, queryId }: PluginTransformQueryArgs): RootOperationNode {
        if (node.kind === 'SelectQueryNode') {
          firstRead ??= queryId;
        }
        return node;
      },
      async transformResult({ result, queryId }: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
        if (queryId === firstRead) {
          compared.resolve();
          await release.promise;
        }
        return result;
      },
    }),
    true,
  );
  let second: Promise<void> | undefined;
  try {
    await Promise.race([compared.promise, first.then(() => assert.fail('The first write never read its access.'))]);
    await assert.rejects(
      db.selectFrom(table).select('id').where('id', '=', id).forUpdate().noWait().executeTakeFirst(),
      { code: '55P03' },
    );
    second = assert.rejects(
      write(
        db.withPlugin({
          transformQuery({ node }: PluginTransformQueryArgs): RootOperationNode {
            attempted.resolve();
            return node;
          },
          transformResult: async ({ result }) => result,
        }),
        false,
      ),
      { status: 409, code: 'resource_changed' },
    );
    await Promise.race([
      attempted.promise,
      second.then(() => assert.fail('The second write never reached the database.')),
    ]);
  } finally {
    release.resolve();
    await Promise.all([first, second]);
  }
}
