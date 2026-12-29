import assert from 'node:assert/strict';
import { hash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { type Database, openDatabase } from '@exposemcp/hub/db/database.ts';
import { migrateToLatest } from '@exposemcp/hub/db/migrate.ts';
import { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { ConsoleSessionRepository } from './console-session-repository.ts';

const postgresUrl = process.env.TEST_POSTGRES_URL;

const payload = {
  userId: 'account',
  authenticatedAtMs: 1234000,
  email: 'listed@example.com',
  refreshToken: 'provider-refresh',
  logoutHint: 'provider-logout',
};

for (const dialect of ['SQLite', 'PostgreSQL'] as const) {
  describe(`Console sessions ${dialect}`, { skip: dialect === 'PostgreSQL' && !postgresUrl }, () => {
    const schema = dialect === 'PostgreSQL' ? `sessions_${randomUUID().replaceAll('-', '')}` : undefined;
    let connection: Kysely<Database>;
    let db: Kysely<Database>;
    let records: ConsoleSessionRepository;
    let directory: string;
    let schemaCreated = false;

    before(async () => {
      directory = await mkdtemp(join(tmpdir(), 'session-test-'));
      const encryption = await Encryption.create(join(directory, 'key'));
      connection = schema
        ? new Kysely({
            dialect: new PostgresDialect({
              pool: new pg.Pool({ connectionString: postgresUrl, connectionTimeoutMillis: 3000 }),
            }),
          })
        : openDatabase(':memory:');

      if (schema) {
        await connection.schema.createSchema(schema).execute();
        schemaCreated = true;
      }

      db = schema ? connection.withSchema(schema) : connection;
      await migrateToLatest(connection, schema);
      records = new ConsoleSessionRepository(db, encryption);
    });

    after(async () => {
      try {
        if (schema && schemaCreated) {
          await connection.schema.dropSchema(schema).cascade().execute();
        }
      } finally {
        await connection.destroy();
        await rm(directory, { recursive: true });
      }
    });

    beforeEach(async () => {
      await db.deleteFrom('console_sessions').execute();
      await records.create('private-browser-id', payload);
    });

    test('stores a digest and an encrypted login for thirty days', async () => {
      const row = await db.selectFrom('console_sessions').selectAll().executeTakeFirstOrThrow();

      assert.equal(row.id_hash, hash('sha256', 'private-browser-id', 'hex'));
      assert.equal(row.user_id, 'account');
      assert.equal(row.created_at, row.checked_at);
      assert.equal(Date.parse(row.expires_at) - Date.parse(row.checked_at), 2_592_000_000);
      assert.doesNotMatch(JSON.stringify(row), /private-browser-id|provider-refresh|provider-logout|listed@example/);

      assert.deepEqual((await records.find('private-browser-id'))?.payload, payload);
    });

    test('rotation preserves sign-in time and rejects late writes', async () => {
      await db.updateTable('console_sessions').set({ checked_at: '2020-01-01T00:00:00.000Z' }).execute();
      const previous = await records.find('private-browser-id');
      assert.ok(previous);

      assert.equal(await records.checked('private-browser-id', previous, 'newest'), true);
      assert.equal(await records.checked('private-browser-id', previous, 'stale'), false);

      const row = await db.selectFrom('console_sessions').selectAll().executeTakeFirstOrThrow();
      assert.equal(Date.parse(row.expires_at) - Date.parse(row.checked_at), 2_592_000_000);
      assert.deepEqual((await records.find('private-browser-id'))?.payload, { ...payload, refreshToken: 'newest' });
    });

    test('logout wins over a pending provider check', async () => {
      const previous = await records.find('private-browser-id');
      assert.ok(previous);

      await records.remove('private-browser-id');

      assert.equal(await records.checked('private-browser-id', previous, 'late'), false);
      assert.equal(await records.find('private-browser-id'), null);
    });

    test('expired sessions cannot be read or renewed before bounded cleanup', async () => {
      const previous = await records.find('private-browser-id');
      assert.ok(previous);

      for (let index = 0; index < 100; index++) {
        await records.create(`expired-${index}`, payload);
      }

      await db.updateTable('console_sessions').set({ expires_at: new Date().toISOString() }).execute();
      await records.create('live', payload);

      assert.equal(await records.find('private-browser-id'), null);
      assert.equal(await records.checked('private-browser-id', previous, 'late'), false);

      await records.deleteExpired();
      assert.equal((await db.selectFrom('console_sessions').select('id_hash').execute()).length, 2);

      await records.deleteExpired();
      assert.equal((await db.selectFrom('console_sessions').select('id_hash').execute()).length, 1);
      assert.ok(await records.find('live'));
    });
  });
}
