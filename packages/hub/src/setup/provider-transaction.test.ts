import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type Database, openDatabase } from '@exposemcp/hub/db/database.ts';
import { migrateToLatest } from '@exposemcp/hub/db/migrate.ts';
import { providerCandidate } from '@exposemcp/hub/integrations/active-login-provider.ts';
import { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { replaceProvider } from './change-login-provider.ts';

const postgresUrl = process.env.TEST_POSTGRES_URL;
const createdAt = '2026-01-01T00:00:00.000Z';

/** Limits PostgreSQL tests to a new schema and SQLite tests to memory. */
async function database(t: TestContext, dialect: 'SQLite' | 'PostgreSQL'): Promise<Kysely<Database>> {
  const schema = dialect === 'PostgreSQL' ? `hub_test_${randomUUID().replaceAll('-', '')}` : undefined;
  const connection = schema
    ? new Kysely<Database>({
        dialect: new PostgresDialect({
          pool: new pg.Pool({ connectionString: postgresUrl, connectionTimeoutMillis: 3000 }),
        }),
      })
    : openDatabase(':memory:');

  let created = false;
  t.after(async () => {
    try {
      if (schema && created) {
        await connection.schema.dropSchema(schema).cascade().execute();
      }
    } finally {
      await connection.destroy();
    }
  });

  if (schema) {
    await connection.schema.createSchema(schema).execute();
    created = true;
  }

  await migrateToLatest(connection, schema);

  return schema ? connection.withSchema(schema) : connection;
}

/** Gives the old provider an active user, an app alias, a session and unfinished OAuth state. */
async function seedAccess(db: Kysely<Database>): Promise<void> {
  const timestamps = { created_at: createdAt, updated_at: createdAt };
  await db
    .insertInto('users')
    .values({
      id: 'local',
      email: 'listed@example.com',
      login_user_id: '1',
      name: 'Previous',
      picture_url: 'https://example.com/photo',
      ...timestamps,
    })
    .execute();

  await seedCredentials(db);
  await seedSessions(db);

  const types = ['redirect_uri', 'oauth_resource', 'tunnel', 'dns_record'] as const;
  await db
    .insertInto('external_resources')
    .values(types.map((type) => ({ type, name: type, external_id: type, created_at: createdAt })))
    .execute();
}

/** Stores a remembered grant alongside the independent API key. */
async function seedCredentials(db: Kysely<Database>): Promise<void> {
  const credential = {
    status: 'active',
    key_hint: null,
    expires_at: null,
    redirect_uris: null,
    requested_mcp_id: null,
    created_at: createdAt,
    updated_at: createdAt,
  } as const;

  await db
    .insertInto('credentials')
    .values([
      {
        ...credential,
        id: 'grant',
        name: 'App',
        type: 'oauth_grant',
        user_id: '1',
        user_email: 'listed@example.com',
        client_id: 'client',
        key_hash: null,
        remember_app: 1,
      },
      {
        ...credential,
        id: 'key',
        name: 'Script',
        type: 'api_key',
        user_id: null,
        user_email: null,
        client_id: null,
        key_hash: 'hash',
        remember_app: 0,
      },
    ])
    .execute();
  await db
    .insertInto('credential_clients')
    .values({ credential_id: 'grant', user_id: '1', client_id: 'alias' })
    .execute();
}

/** Adds one row in every store that can continue an old login. */
async function seedSessions(db: Kysely<Database>): Promise<void> {
  const session = { created_at: createdAt, user_id: '1', checked_at: createdAt };
  await db
    .insertInto('console_sessions')
    .values({ ...session, id_hash: 'hash', payload: 'sealed', expires_at: createdAt })
    .execute();
  await db
    .insertInto('oauth_logins')
    .values({
      ...session,
      grant_id: 'grant',
      client_id: 'client',
      email: 'listed@example.com',
      email_verified: 1,
      name: null,
      picture_url: null,
      refresh_token: 'sealed',
    })
    .execute();
  await db
    .insertInto('oauth_records')
    .values({
      model: 'Interaction',
      id_hash: 'hash',
      uid: 'login',
      payload: 'sealed',
      grant_id: null,
      consumed_at: null,
      expires_at: null,
      created_at: createdAt,
    })
    .execute();
}

/** Checks deletion and preservation independently, including API key metadata. */
async function verifyAccess(db: Kysely<Database>, originalKeys: unknown): Promise<void> {
  for (const table of ['credential_clients', 'console_sessions', 'oauth_logins', 'oauth_records'] as const) {
    assert.deepEqual(await db.selectFrom(table).selectAll().execute(), []);
  }

  const user = await db.selectFrom('users').selectAll().executeTakeFirstOrThrow();
  const resources = await db.selectFrom('external_resources').select('type').orderBy('type').execute();

  assert.deepEqual([user.login_user_id, user.name, user.picture_url], [null, null, null]);
  assert.deepEqual(
    resources.map(({ type }) => type),
    ['dns_record', 'tunnel'],
  );
  assert.deepEqual(await db.selectFrom('credentials').selectAll().execute(), originalKeys);
}

for (const dialect of ['SQLite', 'PostgreSQL'] as const) {
  const skip = dialect === 'PostgreSQL' && !postgresUrl;

  test(`${dialect} replaces provider settings and clears only provider-bound state`, { skip }, async (t) => {
    const db = await database(t, dialect);
    const directory = await mkdtemp(join(tmpdir(), 'provider-'));
    t.after(() => rm(directory, { recursive: true }));

    const encryption = await Encryption.create(join(directory, 'key'));
    const settings = new SettingsRepository(db);
    const store = new HubSettingsStore(settings, encryption);
    const integrations = new Integrations(settings, encryption);

    const previous = { name: 'workos', identity: 'https://auth.example.com' } as const;
    await integrations.saveProvider(previous, {
      authkitUrl: previous.identity,
      clientId: 'client_test',
      apiKey: 'test-key',
    });

    await store.setUp({ publicUrl: 'https://hub.example.com', ownerEmail: 'owner@example.com' });
    const initial = await store.find();
    assert.ok(initial);
    await store.claimOwner('old-owner', initial);
    await settings.save('auto_approval', { ownerUserId: 'old-owner', mcpIds: null });
    await seedAccess(db);

    const hub = await store.find();
    assert.ok(hub);
    const keys = await db.selectFrom('credentials').selectAll().where('type', '=', 'api_key').execute();
    const candidate = providerCandidate('keycloak', {
      issuerUrl: 'https://issuer.example.com',
      clientId: 'hub',
      clientSecret: 'test-only',
    });

    await replaceProvider(settings, encryption, { hub, previous, candidate });

    const current = await store.find();
    assert.ok(current);
    assert.equal(current.ownerUserId, null);
    assert.notEqual(current.sessionPassword, hub.sessionPassword);
    assert.deepEqual([current.publicUrl, current.ownerEmail], [hub.publicUrl, hub.ownerEmail]);

    assert.equal(await settings.find('auto_approval'), null);
    assert.equal(await integrations.find('workos'), null);
    assert.deepEqual(await integrations.activeProvider(), candidate.provider);
    assert.deepEqual(await integrations.find('keycloak'), candidate.values);
    assert.ok(!JSON.stringify(await settings.find('keycloak')).includes('test-only'));

    await verifyAccess(db, keys);
  });

  test(`${dialect} only one competing verified subject can claim the owner`, { skip }, async (t) => {
    const db = await database(t, dialect);
    const directory = await mkdtemp(join(tmpdir(), 'owner-'));
    t.after(() => rm(directory, { recursive: true }));

    const encryption = await Encryption.create(join(directory, 'key'));
    const store = new HubSettingsStore(new SettingsRepository(db), encryption);
    await store.setUp({ publicUrl: 'https://hub.example.com', ownerEmail: 'owner@example.com' });
    const initial = await store.find();
    assert.ok(initial);

    const subjects = ['first', 'second'];
    const results = await Promise.all(subjects.map((subject) => store.claimOwner(subject, initial)));

    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await store.find())?.ownerUserId, subjects[results.indexOf(true)]);
  });
}
