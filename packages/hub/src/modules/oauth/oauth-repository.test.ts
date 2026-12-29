import assert from 'node:assert/strict';
import { hash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { type Database, openDatabase } from '@exposemcp/hub/db/database.ts';
import { createMigrator, migrateToLatest } from '@exposemcp/hub/db/migrate.ts';
import { UserRepository } from '@exposemcp/hub/modules/users/user-repository.ts';
import { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { OAuthRepository } from './oauth-repository.ts';

const postgresUrl = process.env.TEST_POSTGRES_URL;

/** Adds a complete grant to the registered test client. */
async function addGrant(records: OAuthRepository, grantId: string, userId: string): Promise<void> {
  await records.adapter('Grant').upsert(grantId, {}, 31_536_000);
  await records.adapter('RefreshToken').upsert(`token-${grantId}`, { grantId }, 2_592_000);
  await records.addLogin(grantId, 'client', {
    confirmedAt: null,
    identity: {
      userId,
      email: `${grantId}@example.com`,
      emailVerified: true,
      name: null,
      pictureUrl: null,
      authenticatedAtMs: null,
    },
    refreshToken: 'provider-secret',
  });
}

/** Seeds a controlled number of client rows without running hundreds of HTTP requests. */
async function seedRegistrations(
  db: Kysely<Database>,
  encryption: Encryption,
  count: number,
  expiresAt: string,
): Promise<void> {
  const payload = await encryption.encrypt('{}');
  const createdAt = new Date().toISOString();

  for (let offset = 0; offset < count; offset += 100) {
    const length = Math.min(100, count - offset);
    await db
      .insertInto('oauth_records')
      .values(
        Array.from({ length }, (_, index) => ({
          model: 'Client',
          id_hash: hash('sha256', String(offset + index), 'hex'),
          payload,
          grant_id: null,
          uid: null,
          created_at: createdAt,
          consumed_at: null,
          expires_at: expiresAt,
        })),
      )
      .execute();
  }
}

for (const dialect of ['SQLite', 'PostgreSQL'] as const) {
  describe(`OAuth ${dialect}`, { skip: dialect === 'PostgreSQL' && !postgresUrl }, () => {
    const schema = dialect === 'PostgreSQL' ? `hub_test_${randomUUID().replaceAll('-', '')}` : undefined;
    let connection: Kysely<Database>;
    let db: Kysely<Database>;
    let records: OAuthRepository;
    let encryption: Encryption;
    let directory: string;
    let schemaCreated = false;

    before(async () => {
      directory = await mkdtemp(join(tmpdir(), 'oauth-test-'));
      encryption = await Encryption.create(join(directory, 'key'));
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
      records = new OAuthRepository(db, encryption);
    });

    beforeEach(async () => {
      await db.deleteFrom('oauth_records').execute();
      await db.deleteFrom('oauth_logins').execute();
      await new SettingsRepository(db).delete('oauth_keys');

      await records.initializeKeys(await encryption.encrypt('test keys'));
    });

    after(async () => {
      try {
        if (schema && schemaCreated) {
          await connection.schema.dropSchema(schema).cascade().execute();
        }
      } finally {
        await connection?.destroy();
        if (directory) {
          await rm(directory, { recursive: true });
        }
      }
    });

    test('rolling back 011 removes both OAuth tables', async () => {
      const migrator = createMigrator(connection, schema);

      assert.equal((await migrator.migrateTo('011_oauth')).error, undefined);
      assert.equal((await migrator.migrateDown()).error, undefined);

      const tables = await connection.introspection.getTables();
      assert.ok(
        !tables.some((table) => table.schema === schema && ['oauth_records', 'oauth_logins'].includes(table.name)),
      );

      await migrateToLatest(connection, schema);
    });

    test('competing initializers agree on one sealed key value', async () => {
      const settings = new SettingsRepository(db);
      await settings.delete('oauth_keys');
      const candidates = await Promise.all(['first', 'second'].map((value) => encryption.encrypt(value)));

      await Promise.all(candidates.map((value) => records.initializeKeys(value)));

      const row = (await settings.find('oauth_keys')) as { ciphertext: string };
      assert.ok(candidates.includes(row.ciphertext));
      assert.ok(['first', 'second'].includes(await encryption.decrypt(row.ciphertext)));
    });

    test('the adapter hashes identifiers and encrypts the full record', async () => {
      const codes = records.adapter('AuthorizationCode');

      await codes.upsert('private-code', { uid: 'uid', accountId: 'person', grantId: 'first' }, 60);
      const row = await db.selectFrom('oauth_records').selectAll().executeTakeFirstOrThrow();

      assert.equal(row.id_hash, hash('sha256', 'private-code', 'hex'));
      assert.ok(!row.payload.includes('person'));
      assert.equal((await codes.findByUid('uid'))?.accountId, 'person');
    });

    test('only one concurrent code claim succeeds', async () => {
      const codes = records.adapter('AuthorizationCode');
      await codes.upsert('private-code', {}, 60);

      const results = await Promise.allSettled([codes.consume('private-code'), codes.consume('private-code')]);

      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      assert.ok((await codes.find('private-code'))?.consumed);
    });

    test('expired records cannot be read or claimed', async () => {
      const codes = records.adapter('AuthorizationCode');
      await codes.upsert('stale', { uid: 'expired' }, -1);

      assert.equal(await codes.find('stale'), undefined);
      assert.equal(await codes.findByUid('expired'), undefined);
      await assert.rejects(codes.consume('stale'));
    });

    test('only the exact live grant supplies identity, even when another grant survives', async () => {
      await records.adapter('Client').upsert('client', {});
      await addGrant(records, 'g1', 'person');
      await addGrant(records, 'g2', 'person');
      const first = hash('sha256', 'g1', 'hex');
      const second = hash('sha256', 'g2', 'hex');

      assert.equal((await records.findSavedGrant('person', 'client', second))?.profile.email, 'g2@example.com');
      assert.equal(await records.findSavedGrant('other', 'client', second), null);
      assert.equal(await records.findSavedGrant('person', 'other', second), null);

      await records.adapter('Grant').destroy('g2');

      assert.equal(await records.login('g2'), undefined);
      assert.equal(await records.adapter('RefreshToken').find('token-g2'), undefined);
      assert.equal(await records.findSavedGrant('person', 'client', second), null);
      assert.equal((await records.findSavedGrant('person', 'client', first))?.profile.email, 'g1@example.com');
    });

    test('only the matching unlinked address supplies its creation time', async () => {
      const users = new UserRepository(db);
      const stamp = new Date().toISOString();
      const entry = { id: 'candidate', email: 'candidate@example.com' };
      await db
        .insertInto('users')
        .values({
          ...entry,
          login_user_id: null,
          name: null,
          picture_url: null,
          created_at: stamp,
          updated_at: stamp,
        })
        .execute();

      try {
        const matches = await users.unlinked(undefined, entry.email);
        const unrelated = await users.unlinked(undefined, 'other@example.com');

        assert.deepEqual(matches, [{ ...entry, createdAt: stamp }]);
        assert.deepEqual(unrelated, []);
      } finally {
        await db.deleteFrom('users').where('id', '=', entry.id).execute();
      }
    });

    test('rotation saves the encrypted replacement and check timestamp', async () => {
      await records.adapter('Client').upsert('client', {});
      await addGrant(records, 'g2', 'person');

      const confirmedAt = new Date().toISOString();
      const identity = {
        userId: 'person',
        name: 'New Name',
        pictureUrl: 'https://example.com/new.png',
        email: 'current@example.com',
        emailVerified: false,
        authenticatedAtMs: null,
      };

      const saved = await records.checked('g2', { status: 'active', refreshToken: 'rotated', identity }, confirmedAt);

      const row = await records.login('g2');
      assert.equal(saved, true);
      assert.ok(row?.checked_at);
      assert.equal(row.identity_confirmed_at, confirmedAt);
      assert.deepEqual(
        [row.email, row.email_verified, row.name, row.picture_url],
        [identity.email, 0, identity.name, identity.pictureUrl],
      );

      assert.notEqual(row.refresh_token, 'rotated');
      assert.equal(await encryption.decrypt(row.refresh_token!), 'rotated');
    });

    test('disconnect leaves another user of the same client signed in', async () => {
      await records.adapter('Client').upsert('client', {});
      await addGrant(records, 'g1', 'person');
      await addGrant(records, 'g3', 'other');

      await db.transaction().execute((transaction) => records.endLogins('person', ['client'], transaction));

      assert.equal(await records.adapter('Grant').find('g1'), undefined);
      assert.ok(await records.adapter('Grant').find('g3'));
    });

    test('a cleanup batch removes at most 500 expired registrations', async () => {
      await seedRegistrations(db, encryption, 501, '2000-01-01T00:00:00.000Z');

      await records.cleanup();

      const remaining = await db.selectFrom('oauth_records').select('id_hash').execute();
      assert.equal(remaining.length, 1);
    });

    test('concurrent registrations cannot both claim the last free slot', async () => {
      await seedRegistrations(db, encryption, 999, '2100-01-01T00:00:00.000Z');
      const clients = records.adapter('Client');

      const results = await Promise.allSettled([clients.upsert('last', {}), clients.upsert('overflow', {})]);

      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      await assert.rejects(clients.upsert('extra', {}), { statusCode: 429 });
    });
  });
}
