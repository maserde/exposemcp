import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { PublicKey } from '@mcp-platform/shared';
import Sqlite from 'better-sqlite3';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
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
