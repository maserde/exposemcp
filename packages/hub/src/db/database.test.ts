import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { PublicKey } from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { CredentialRepository } from '../access/credential-repository.ts';
import { McpRepository } from '../access/mcp-repository.ts';
import { UserRepository } from '../access/user-repository.ts';
import { ExternalResourceRepository } from '../external-resources/external-resource-repository.ts';
import { SettingsRepository } from '../settings/settings-repository.ts';
import { type Database, openDatabase } from './database.ts';
import { createMigrator, migrateToLatest } from './migrate.ts';
import { PairingTokenRepository } from './pairing-token-repository.ts';
import { RelayRepository } from './relay-repository.ts';

const postgresUrl = process.env.TEST_POSTGRES_URL;
const publicKey: PublicKey = { kty: 'OKP', crv: 'Ed25519', x: 'A'.repeat(43) };
const now = new Date('2026-12-25T12:00:00.000Z');
const later = new Date('2026-12-25T12:00:01.000Z');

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
    let created = false;

    after(async () => {
      try {
        if (schema && created) {
          await db.schema.dropSchema(schema).cascade().execute();
        }
      } finally {
        await db?.destroy();
      }
    });

    before(async () => {
      db = schema
        ? new Kysely({
            dialect: new PostgresDialect({
              pool: new pg.Pool({
                connectionString: postgresUrl,
                connectionTimeoutMillis: 3_000,
              }),
            }),
          })
        : openDatabase(':memory:');

      if (schema) {
        await db.schema.createSchema(schema).execute();
        created = true;
      }
      const scoped = schema ? db.withSchema(schema) : db;
      relays = new RelayRepository(scoped);
      tokens = new PairingTokenRepository(scoped);
      settings = new SettingsRepository(scoped);
      mcps = new McpRepository(scoped);
      credentials = new CredentialRepository(scoped);
      external = new ExternalResourceRepository(scoped);
      await migrateToLatest(db, schema);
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
          assert.deepEqual((await credentials.callAccess(id, 'mcp_legacy', false))?.names, ['read']);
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
      const tool = (name: string) => ({ name, inputSchema: { type: 'object' as const } });
      assert.deepEqual(await mcps.saveReported('relay-5', 'files', [tool('read'), tool('write')]), []);
      const [mcp] = await mcps.list();
      const [read, write] = await mcps.listTools(mcp!.id);
      const key = (name: string, includeFutureTools: boolean) =>
        credentials.createApiKey({
          name,
          keyHash: name,
          keyHint: 'abcd',
          expiresAt: later.toISOString(),
          access: [{ mcpId: mcp!.id, includeFutureTools, toolIds: [read!.id] }],
        });
      const [normal, future] = [await key('normal', false), await key('future', true)];
      const [erase] = await mcps.saveReported('relay-5', 'files', [tool('read'), tool('erase')]);
      assert.deepEqual([erase!.name, erase!.review], ['erase', 'new']);
      const toolIds = async (id: string) => (await credentials.findById(id))!.access[0]!.toolIds.sort();
      assert.deepEqual(await toolIds(normal.id), [read!.id]);
      assert.deepEqual(await toolIds(future.id), [read!.id, erase!.id].sort());
      assert.deepEqual(await mcps.saveReported('relay-5', 'files', []), []);
      assert.equal((await mcps.listTools(mcp!.id)).length, 3, 'an offline MCP keeps its tools');
      assert.equal((await mcps.markToolReviewed(erase!.id))!.review, 'reviewed');

      await credentials.update(normal.id, {
        access: [{ mcpId: mcp!.id, includeFutureTools: false, toolIds: [write!.id] }],
      });
      assert.deepEqual(await toolIds(normal.id), [write!.id]);
      assert.equal((await mcps.update(mcp!.id, { hostname: 'a.example.com', exposed: true }))!.exposed, true);
      assert.equal((await mcps.findByHostname('a.example.com'))!.id, mcp!.id);
      await relays.delete('relay-5');
      assert.deepEqual((await credentials.findById(normal.id))!.access, []);
      assert.deepEqual(await mcps.listTools(), []);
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
      assert.equal(await credentials.countPending(), 1);
      assert.deepEqual(await credentials.findClient('user_1', 'client_1'), client);
      await credentials.update(client.id, { status: 'active' });
      assert.equal(await credentials.countPending(), 0);

      const admit = () => credentials.admit(client.id, { mcpId: mcp!.id, toolIds: [], rememberApp: true });
      await Promise.all([admit(), admit()]);
      const [remembered] = await credentials.listRemembered('user_1');
      assert.deepEqual([remembered!.id, (await credentials.findById(remembered!.id))!.access.length], [client.id, 1]);
      await credentials.addRegistration(client.id, 'user_1', 'client_2');
      await credentials.addRegistration(client.id, 'user_1', 'client_2');
      assert.equal((await credentials.findClient('user_1', 'client_2'))!.id, client.id);
      assert.equal(await credentials.findClient('user_2', 'client_2'), null);
      await credentials.update(client.id, { status: 'revoked' });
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
