import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs, { access, chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { backUpDaily, snapshotDatabase, validateDatabase } from '@exposemcp/hub/db/backup-database.ts';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { createMigrator, migrateToLatest, migrationNames } from '@exposemcp/hub/db/migrate.ts';
import { createHub } from '@exposemcp/hub/hub.ts';
import { HubIdentityStore } from '@exposemcp/hub/identity/hub-identity-store.ts';
import type { Credential } from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import { CredentialRepository } from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import type { Relay } from '@exposemcp/hub/modules/relays/relay-repository.ts';
import { RelayRepository } from '@exposemcp/hub/modules/relays/relay-repository.ts';
import { type HubPaths, hubPaths } from '@exposemcp/hub/paths.ts';
import { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { startFakeWorkOs } from '@exposemcp/hub/testing/fake-workos.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import { readBackup, writeBackup } from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';
import { DEFAULT_MIGRATION_TABLE } from 'kysely/migration';
import pino from 'pino';
import { exportHub, restoreHub } from './hub-backup.ts';
import { setUpHub } from './set-up-hub.ts';

interface BackupFixture {
  dir: string;
  paths: HubPaths;
}
interface BackupContents {
  relay: Relay;
  credential: Credential;
}
interface BackupCliResult {
  status: any;
  stdout: string;
  stderr: string;
}

const PASSWORD = 'fake backup password for tests';
const SECRET = 'FAKE_SECRET_DO_NOT_PRINT';
const logger = pino({ level: 'silent' });
const password = async (): Promise<string> => PASSWORD;

/** Makes a private sandbox, with a short path for Unix sockets on macOS. */
async function setup(t: TestContext): Promise<BackupFixture> {
  const dir = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'hub-backup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, paths: hubPaths(dir) };
}

/** Creates application rows with actual encryption and credential storage. */
async function populate(paths: HubPaths): Promise<BackupContents> {
  const db = openDatabase(paths.database);
  try {
    const relay = await new RelayRepository(db).create({ id: 'fixture-relay', name: 'office' });
    const credential = await new CredentialRepository(db).createApiKey(
      {
        name: 'fixture key',
        keyHash: 'test-hash',
        keyHint: 'fixture',
        expiresAt: '2031-01-01T00:00:00.000Z',
        access: [],
      },
      { unlimited: true },
    );
    const encryption = await Encryption.load(paths.encryptionKey);
    assert.ok(encryption);
    await new SettingsRepository(db).save('fixture-setting', { value: await encryption.encrypt(SECRET) });
    return { relay, credential };
  } finally {
    await db.destroy();
  }
}

/** Leaves one pending migration and an existing application row. */
async function oldDatabase(paths: HubPaths): Promise<void> {
  const db = openDatabase(paths.database);
  try {
    const { error } = await createMigrator(db).migrateUp();
    assert.equal(error, undefined);
    await new RelayRepository(db).create({ id: 'old-relay', name: 'old' });
  } finally {
    await db.destroy();
  }
}

/** Lists the applied migrations directly from a fixture or snapshot. */
function applied(file: string): unknown[] {
  const db = new Sqlite(file, { readonly: true, fileMustExist: true });
  try {
    return db.prepare(`SELECT name FROM ${DEFAULT_MIGRATION_TABLE} ORDER BY name`).pluck().all();
  } finally {
    db.close();
  }
}

/** Runs the Hub backup CLI against only the isolated fixture. */
async function hubCli(
  paths: HubPaths,
  args: string[],
  input: string = PASSWORD,
  environment: NodeJS.ProcessEnv = {},
): Promise<BackupCliResult> {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../cli/main.ts', import.meta.url)), ...args], {
    env: { ...process.env, ...environment, DATA_DIR: join(paths.database, '..') },
    stdio: 'pipe',
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdin.end(`${input}\n`);
  const [status] = await once(child, 'close');
  return { status, stdout, stderr };
}

test('makes one startup and daily snapshot per UTC date, keeps seven, and retries failures', async (t) => {
  const { paths } = await setup(t);
  const hub = await createHub({ paths, logger });
  try {
    assert.deepEqual(await readdir(paths.backups), [`daily-${new Date().toISOString().slice(0, 10)}.sqlite`]);
  } finally {
    await hub.close();
  }
  await populate(paths);
  const events: string[] = [];
  const logging = pino(
    { serializers: { error: pino.stdSerializers.err } },
    {
      write: (line: string) => {
        events.push(line);
      },
    },
  );
  const first = new Date('2090-01-01T00:00:00.000Z');
  const broken = { ...paths, database: `${paths.database}-missing` };
  await backUpDaily(broken, logging, first);
  assert.match(events.join(''), /daily_backup_failed.*unable to open database file.*SQLITE_CANTOPEN/);
  await backUpDaily(paths, logging, first);
  await backUpDaily(paths, logging, first);
  assert.equal(events.filter((line) => line.includes('daily_backup_created')).length, 1);
  const snapshot = join(paths.backups, 'daily-2090-01-01.sqlite');
  assert.equal((await stat(snapshot)).mode & 0o777, 0o600);
  validateDatabase(snapshot);
  for (let day = 2; day <= 9; day++) {
    await backUpDaily(paths, logger, new Date(Date.UTC(2090, 0, day)));
  }
  assert.deepEqual(
    (await readdir(paths.backups)).sort(),
    [3, 4, 5, 6, 7, 8, 9].map((day) => `daily-2090-01-0${day}.sqlite`),
  );
});

test('backs up before pending migrations and retains only seven before-update snapshots', async (t) => {
  const { paths } = await setup(t);
  await oldDatabase(paths);
  await mkdir(paths.backups);
  for (let day = 1; day <= 7; day++) {
    await writeFile(join(paths.backups, `before-update-2000-01-0${day}T00-00-00.000Z.sqlite`), 'fixture');
  }
  const hub = await createHub({ paths, logger });
  await hub.close();
  const files = (await readdir(paths.backups)).filter((name) => name.startsWith('before-update-')).sort();
  assert.equal(files.length, 7);
  assert.match(files[0]!, /2000-01-02/);
  assert.deepEqual(applied(join(paths.backups, files[6]!)), migrationNames().slice(0, 1));
  assert.deepEqual(applied(paths.database), migrationNames());
});

test('blocks both Hub startup and offline setup when a pre-migration backup fails', async (t) => {
  const { paths } = await setup(t);
  const workos = await startFakeWorkOs(t);
  await oldDatabase(paths);
  const before = await readFile(paths.database);
  await writeFile(paths.backups, 'not a directory');
  await assert.rejects(createHub({ paths, logger }), /before migrations.*database was not changed.*EEXIST/i);
  await assert.rejects(
    setUpHub(
      paths,
      { publicUrl: 'https://hub.example.com', ownerEmail: 'owner@example.com', workos: workos.settings },
      workos.api,
    ),
    /before migrations/,
  );
  assert.deepEqual(await readFile(paths.database), before);
  assert.deepEqual(applied(paths.database), migrationNames().slice(0, 1));
  const appLog = (await readdir(paths.logs)).find((name) => name.startsWith('app-'));
  assert.match(await readFile(join(paths.logs, appLog!), 'utf8'), /before_update_backup_failed.*EEXIST/);
  await rm(paths.backups);
  await setUpHub(
    paths,
    { publicUrl: 'https://hub.example.com', ownerEmail: 'owner@example.com', workos: workos.settings },
    workos.api,
  );
  assert.equal((await readdir(paths.backups)).filter((name) => name.startsWith('before-update-')).length, 1);
  assert.deepEqual(applied(paths.database), migrationNames());
});

test('exports online, refuses online restore, and restores credentials, decryptable settings and identity offline', async (t) => {
  const { paths } = await setup(t);
  const { paths: restored } = await setup(t);
  const hub = await createHub({ paths, logger });
  t.after(() => hub.close());
  await hub.ownerServer.listen({ path: paths.ownerSocket });
  const expected = await populate(paths);
  const stamp = '2026-01-01T00:00:00.000Z';
  const source = openDatabase(paths.database);
  try {
    await source
      .insertInto('roles')
      .values({ id: 'rol_backup', name: 'backup-role', created_at: stamp, updated_at: stamp })
      .execute();
    await source.insertInto('role_actions').values({ role_id: 'rol_backup', action: 'roles.manage' }).execute();
    await source
      .insertInto('users')
      .values({
        id: 'usr_backup',
        email: 'backup@example.com',
        role_id: 'rol_backup',
        created_at: stamp,
        updated_at: stamp,
      })
      .execute();
  } finally {
    await source.destroy();
  }
  const originalIdentity = (await HubIdentityStore.load(paths.identity))?.current;
  const output = await hubCli(paths, ['backup', 'export', '--json']);
  assert.equal(output.status, 0, output.stderr);
  const { file, copy, restore } = JSON.parse(output.stdout);
  assert.match(copy, /docker compose cp 'hub:.*\.age' \./);
  assert.match(restore, /mkdir -p \/data\/backups && cat > \/data\/backups\/restore\.age/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const encrypted = await readFile(file);
  assert.match(encrypted.toString('ascii', 0, 22), /^age-encryption.org\/v1/);
  assert.ok(!encrypted.includes(Buffer.from(SECRET)));
  assert.ok(!encrypted.includes(Buffer.from(originalIdentity!.keyPair.privateKey.d)));
  const blocked = await hubCli(paths, ['backup', 'restore', file, '--replace']);
  assert.match(blocked.stderr, /docker compose stop hub.*docker compose run --rm hub hub backup restore/);
  const recovered = await hubCli(restored, ['backup', 'restore', file]);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.match(recovered.stdout, /Do not run two copies/);
  const newHub = await createHub({ paths: restored, logger });
  try {
    const result = await newHub.ownerServer.inject('/api/v1/relays');
    assert.equal(result.json().items[0].id, expected.relay.id);
    const db = openDatabase(restored.database);
    try {
      assert.deepEqual(await new CredentialRepository(db).findByKeyHash('test-hash'), expected.credential);
      assert.deepEqual(await db.selectFrom('roles').select('name').where('id', '=', 'rol_backup').executeTakeFirst(), {
        name: 'backup-role',
      });
      assert.deepEqual(
        await db.selectFrom('role_actions').select('action').where('role_id', '=', 'rol_backup').executeTakeFirst(),
        { action: 'roles.manage' },
      );
      assert.deepEqual(
        await db.selectFrom('users').select('role_id').where('id', '=', 'usr_backup').executeTakeFirst(),
        { role_id: 'rol_backup' },
      );
      const saved = (await new SettingsRepository(db).find('fixture-setting')) as { value: string };
      assert.equal(await (await Encryption.load(restored.encryptionKey))?.decrypt(saved.value), SECRET);
    } finally {
      await db.destroy();
    }
    assert.deepEqual((await HubIdentityStore.load(restored.identity))?.current, originalIdentity);
  } finally {
    await newHub.close();
  }
  const date = new Date().toISOString().slice(0, 10);
  const audit =
    (await readFile(join(paths.logs, `audit-${date}.log`), 'utf8')) +
    (await readFile(join(restored.logs, `audit-${date}.log`), 'utf8'));
  assert.match(audit, /hub_backup_exported/);
  assert.match(audit, /hub_backup_restored/);
  for (const text of [audit, output.stdout, output.stderr, blocked.stderr, recovered.stdout, recovered.stderr]) {
    assert.ok(
      !text.includes(PASSWORD) && !text.includes(SECRET) && !text.includes(originalIdentity!.keyPair.privateKey.d),
    );
  }
});

test('refuses wrong passwords, damaged exports, invalid keys, unknown migrations, and the wrong kind without changing data', async (t) => {
  const { dir, paths } = await setup(t);
  const hub = await createHub({ paths, logger });
  await hub.close();
  const file = await exportHub(paths, PASSWORD);
  const original = await readFile(paths.database);
  await assert.rejects(
    restoreHub(paths, file, true, async () => 'incorrect backup password'),
    /wrong or the file is damaged/,
  );
  const broken = join(dir, 'broken.age');
  const ciphertext = await readFile(file);
  await writeFile(broken, ciphertext.subarray(0, ciphertext.length - 1));
  await assert.rejects(restoreHub(paths, broken, true, password), /wrong or the file is damaged/);
  const otherKind = join(dir, 'relay.age');
  await writeBackup(otherKind, 'relay', { 'mcp.json': Buffer.from('{}').toString('base64') }, PASSWORD);
  await assert.rejects(restoreHub(paths, otherKind, true, password), /Relay export in the Hub/);
  const contents = await readBackup(file, 'hub', PASSWORD);
  const badKeys = join(dir, 'bad-keys.age');
  await writeBackup(
    badKeys,
    'hub',
    { ...contents, 'encryption-key.json': Buffer.from('{}').toString('base64') },
    PASSWORD,
  );
  await assert.rejects(restoreHub(paths, badKeys, true, password), /valid encryption-key.json/);
  const newer = join(dir, 'newer.sqlite');
  await writeFile(newer, Buffer.from(contents['hub.sqlite'], 'base64'));
  const db = new Sqlite(newer);
  db.prepare(`INSERT INTO ${DEFAULT_MIGRATION_TABLE} (name, timestamp) VALUES (?, ?)`).run(
    '999_future',
    new Date().toISOString(),
  );
  db.close();
  await assert.rejects(restoreHub(paths, newer, true), /unknown migrations.*newer version/);
  assert.deepEqual(await readFile(paths.database), original);
  assert.ok(!(await readdir(paths.backups)).some((name) => name.startsWith('before-restore-')));
});

test('requires --replace and keeps old database, keys and SQLite sidecars when restoring', async (t) => {
  const { paths } = await setup(t);
  const hub = await createHub({ paths, logger });
  await hub.close();
  const file = await exportHub(paths, PASSWORD);
  await populate(paths);
  const before = await readFile(paths.database);
  await writeFile(`${paths.database}-wal`, 'old WAL fixture');
  await writeFile(`${paths.database}-shm`, 'old SHM fixture');
  await assert.rejects(restoreHub(paths, file, false, password), /Add --replace/);
  const saved = await restoreHub(paths, file, true, password);
  assert.ok(saved);
  assert.deepEqual(await readFile(join(saved, 'hub.sqlite')), before);
  assert.equal(await readFile(join(saved, 'hub.sqlite-wal'), 'utf8'), 'old WAL fixture');
  assert.equal(await readFile(join(saved, 'hub.sqlite-shm'), 'utf8'), 'old SHM fixture');
  await access(join(saved, 'encryption-key.json'));
  await access(join(saved, 'hub-identity.json'));
  await assert.rejects(access(`${paths.database}-wal`));
  await assert.rejects(access(`${paths.database}-shm`));
  validateDatabase(paths.database);
});

test('restores an automatic .sqlite backup and keeps the original encryption and identity keys', async (t) => {
  const { paths } = await setup(t);
  const hub = await createHub({ paths, logger });
  const expected = await populate(paths);
  await backUpDaily(paths, logger, new Date('2090-03-01T00:00:00.000Z'));
  await hub.close();
  const snapshot = join(paths.backups, 'daily-2090-03-01.sqlite');
  const previous = (await HubIdentityStore.load(paths.identity))?.current;
  await rm(paths.database);
  assert.equal(await restoreHub(paths, snapshot, false), null);
  assert.deepEqual((await HubIdentityStore.load(paths.identity))?.current, previous);
  const db = openDatabase(paths.database);
  try {
    assert.deepEqual(await new RelayRepository(db).findById(expected.relay.id), expected.relay);
    const saved = (await new SettingsRepository(db).find('fixture-setting')) as { value: string };
    assert.equal(await (await Encryption.load(paths.encryptionKey))?.decrypt(saved.value), SECRET);
  } finally {
    await db.destroy();
  }
  await rm(paths.encryptionKey);
  await assert.rejects(restoreHub(paths, snapshot, true), /valid encryption-key.json/);
});

const EXPECTED_KEY_REFUSAL = /cannot read the backup's encrypted settings.*original encryption-key\.json/i;
const INITIAL_MIGRATION_COUNT = 1;

/** Saves either the Hub or the integration settings using the actual readers' storage contract. */
async function saveEncryptedSettings(paths: HubPaths, integration: boolean): Promise<void> {
  const db = openDatabase(paths.database);
  try {
    const encryption = await Encryption.load(paths.encryptionKey);
    assert.ok(encryption);
    const settings = new SettingsRepository(db);
    if (integration) {
      await new Integrations(settings, encryption).save('cloudflare', { apiToken: SECRET });
    } else {
      await new HubSettingsStore(settings, encryption).setUp({
        publicUrl: 'https://hub.example.test',
        ownerEmail: 'fixture-owner@example.test',
      });
    }
  } finally {
    await db.destroy();
  }
}

/** Captures every existing file in a test data directory without writing any file contents. */
async function restoreFixtureFiles(dir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const file = join(entry.parentPath, entry.name);
      files.set(file, await readFile(file));
    }
  }
  return files;
}

/** Verifies that refusing the wrong local key does not move or write live files. */
test('refuses a SQLite backup encrypted with a different Hub key without changing files', async (t: TestContext): Promise<void> => {
  const { dir, paths } = await setup(t);
  const { paths: origin } = await setup(t);
  await (await createHub({ paths, logger })).close();
  await (await createHub({ paths: origin, logger })).close();
  await saveEncryptedSettings(origin, false);
  const source = join(origin.backups, 'configured.sqlite');
  await snapshotDatabase(origin.database, source);
  const before = await restoreFixtureFiles(dir);
  await assert.rejects(restoreHub(paths, source, true), EXPECTED_KEY_REFUSAL);
  assert.ok(isDeepStrictEqual(await restoreFixtureFiles(dir), before), 'live restore files must be unchanged');

  const saved = await restoreHub(origin, source, true);
  assert.ok(saved);
});

/** Verifies that the archive is checked using its own key and not the target Hub's key. */
test('refuses an age export whose key cannot read its integration settings without changing files', async (t: TestContext): Promise<void> => {
  const { dir, paths } = await setup(t);
  const { paths: origin } = await setup(t);
  await (await createHub({ paths, logger })).close();
  await (await createHub({ paths: origin, logger })).close();
  await saveEncryptedSettings(origin, true);
  const good = await exportHub(origin, PASSWORD);
  const bad = join(origin.backups, 'wrong-key.age');
  const files = await readBackup(good, 'hub', PASSWORD);
  await writeBackup(
    bad,
    'hub',
    {
      ...files,
      'encryption-key.json': (await readFile(paths.encryptionKey)).toString('base64'),
    },
    PASSWORD,
  );
  const before = await restoreFixtureFiles(dir);
  await assert.rejects(restoreHub(paths, bad, true, password), EXPECTED_KEY_REFUSAL);
  assert.ok(isDeepStrictEqual(await restoreFixtureFiles(dir), before), 'live restore files must be unchanged');
  assert.ok(await restoreHub(paths, good, true, password));
});

/** Checks that a historical schema is restored without running its pending migrations. */
test('restores an older SQLite backup that predates the settings table without migrating it', async (t: TestContext): Promise<void> => {
  const { paths } = await setup(t);
  const { paths: origin } = await setup(t);
  await (await createHub({ paths, logger })).close();
  await oldDatabase(origin);
  assert.ok(await restoreHub(paths, origin.database, true));
  assert.deepEqual(applied(paths.database), migrationNames().slice(0, INITIAL_MIGRATION_COUNT));
});

test('restores a pre-010 backup with MCP tool groups and migrates it on startup', async (t) => {
  const { paths } = await setup(t);
  const { paths: origin } = await setup(t);
  await (await createHub({ paths, logger })).close();
  const db = openDatabase(origin.database);
  const stamp = '2026-01-01T00:00:00.000Z';
  try {
    await migrateToLatest(db);
    await db
      .insertInto('mcp_tool_groups')
      .values({ id: 'agr_backup', name: 'backup-group', created_at: stamp, updated_at: stamp })
      .execute();
    await db
      .insertInto('users')
      .values({ id: 'usr_group_backup', email: 'reader@example.com', created_at: stamp, updated_at: stamp })
      .execute();
    await db
      .insertInto('user_mcp_tool_groups')
      .values({ user_id: 'usr_group_backup', mcp_tool_group_id: 'agr_backup' })
      .execute();
    assert.equal((await createMigrator(db).migrateTo('009_roles')).error, undefined);
  } finally {
    await db.destroy();
  }
  assert.ok(await restoreHub(paths, origin.database, true));
  assert.equal(applied(paths.database).at(-1), '009_roles');
  const hub = await createHub({ paths, logger });
  try {
    const response = await hub.ownerServer.inject('/api/v1/mcp-tool-groups/agr_backup');
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      id: 'agr_backup',
      name: 'backup-group',
      label: null,
      link: { enabled: false, hostname: null, url: null },
      prefixes: [],
      hiddenMcpIds: [],
      access: [],
      userCount: 1,
      apiKeyCount: 0,
      clientCount: 0,
      createdAt: stamp,
      updatedAt: stamp,
    });
  } finally {
    await hub.close();
  }

  assert.equal(applied(paths.database).at(-1), '017_mcp_group_links');
});

test('restores a pre-disconnect backup with its client and migrates it on startup', async (t) => {
  const { paths } = await setup(t);
  const { paths: origin } = await setup(t);
  await (await createHub({ paths, logger })).close();
  const db = openDatabase(origin.database);
  const stamp = '2026-01-01T00:00:00.000Z';
  try {
    assert.equal((await createMigrator(db).migrateTo('007_credential_last_used')).error, undefined);
    await db
      .insertInto('credentials')
      .values({
        id: 'crd_backup',
        name: 'Fixture',
        type: 'oauth_grant',
        status: 'active',
        user_id: 'user_fixture',
        user_email: 'fixture@example.com',
        client_id: 'client_fixture',
        redirect_uris: JSON.stringify(['https://app.example.com/callback']),
        last_used_at: stamp,
        created_at: stamp,
        updated_at: stamp,
      })
      .execute();
  } finally {
    await db.destroy();
  }

  assert.ok(await restoreHub(paths, origin.database, true));
  assert.equal(applied(paths.database).at(-1), '007_credential_last_used');

  const started = Date.now();
  const fixture = await startTestHub(t, { restoredPaths: paths });

  const restored = openDatabase(paths.database);
  try {
    const client = await new CredentialRepository(restored).findClient('user_fixture', 'client_fixture');
    assert.ok(client?.disconnectedAt);
    const cutoff = Date.parse(client.disconnectedAt);
    assert.ok(cutoff >= started && cutoff <= Date.now());
    assert.deepEqual([client.id, client.lastUsedAt, client.rememberApp], ['crd_backup', stamp, true]);
  } finally {
    await restored.destroy();
  }

  await fixture.connectRelay('office', [online('files', ['read'])]);
  const files = await fixture.expose('files');
  const access = await fixture.owner('PATCH', '/api/v1/clients/crd_backup', {
    body: { access: [{ mcpId: files.id }] },
  });

  assert.equal(access.status, 200);

  const subject = { sub: 'user_fixture', client_id: 'client_fixture' };
  fixture.workos.state.users.push({ id: subject.sub, email: 'fixture@example.com', email_verified: true });
  const listed = await fixture.owner('POST', '/api/v1/users', {
    body: { email: 'fixture@example.com', mcpIds: [files.id] },
  });

  assert.equal(listed.status, 201);
  const old = await fixture.workos.sign({ ...subject, aud: files.url, iat: Math.floor(started / 1000) - 1 }, 300);
  assert.equal((await fixture.mcp(files.hostname, old, 'tools/list')).status, 401);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 1500 });
  const fresh = await fixture.tokens.issue(files.hostname, subject);
  assert.equal((await fixture.mcp(files.hostname, fresh, 'tools/list')).status, 200);
  assert.equal((await fixture.mcp(files.hostname, old, 'tools/list')).status, 401);
});

test('the Hub CLI restores with a nonexistent TMPDIR and removes staging after a refusal', async (t) => {
  const { dir, paths } = await setup(t);
  const { paths: target } = await setup(t);
  const hub = await createHub({ paths, logger });
  await hub.close();
  const file = await exportHub(paths, PASSWORD);
  const nonexistent = join(dir, 'unavailable-tmp');
  const recovered = await hubCli(target, ['backup', 'restore', file], PASSWORD, { TMPDIR: nonexistent });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.match(recovered.stdout, /Restored the Hub/);
  validateDatabase(target.database);
  const files = await readBackup(file, 'hub', PASSWORD);
  const damaged = join(dir, 'damaged.age');
  await writeBackup(damaged, 'hub', { ...files, 'hub.sqlite': Buffer.from('not SQLite').toString('base64') }, PASSWORD);
  const rejected = await hubCli(target, ['backup', 'restore', damaged, '--replace'], PASSWORD, { TMPDIR: nonexistent });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /database is damaged/);
  assert.deepEqual(await readdir(target.backups), []);
  await assert.rejects(access(nonexistent));
  validateDatabase(target.database);
});

test('the Hub CLI gives fresh-volume import commands for unreadable age and SQLite files', async (t) => {
  if (process.getuid?.() === 0) {
    t.skip('Root can read a file with mode 000.');
    return;
  }
  const { dir, paths } = await setup(t);
  for (const extension of ['age', 'sqlite']) {
    const file = join(dir, `unreadable.${extension}`);
    await writeFile(file, 'fixture');
    await chmod(file, 0);
    const result = await hubCli(paths, ['backup', 'restore', file]);
    const importPath = `/data/backups/restore.${extension}`;
    assert.equal(result.status, 1);
    assert.match(result.stderr, /cannot read the backup \(EACCES\)/);
    assert.ok(
      result.stderr.includes(
        `docker compose run --rm -T hub sh -c 'umask 077; mkdir -p /data/backups && cat > ${importPath}' < <file>`,
      ),
    );
    assert.ok(result.stderr.includes(`docker compose run --rm hub hub backup restore ${importPath}`));
  }
  await assert.rejects(access(paths.backups));
});

test('migrates after publishing a backup even when old backup cleanup fails', async (t) => {
  const { paths } = await setup(t);
  await oldDatabase(paths);
  await mkdir(paths.backups);
  const oldest = join(paths.backups, 'before-update-2000-01-01T00-00-00.000Z.sqlite');
  for (let day = 1; day <= 7; day++) {
    await writeFile(join(paths.backups, `before-update-2000-01-0${day}T00-00-00.000Z.sqlite`), 'fixture');
  }
  const remove = fs.rm;
  t.mock.method(fs, 'rm', async (...args: Parameters<typeof remove>) => {
    if (args[0] === oldest) {
      throw Object.assign(new Error('Old snapshot is locked'), { code: 'EACCES' });
    }
    return remove(...args);
  });
  syncBuiltinESMExports();
  const events: string[] = [];
  const logging = pino(
    { serializers: { error: pino.stdSerializers.err } },
    {
      write: (line: string) => {
        events.push(line);
      },
    },
  );
  try {
    const hub = await createHub({ paths, logger: logging });
    await hub.close();
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(applied(paths.database), migrationNames());
  const snapshots = (await readdir(paths.backups)).filter((name) => name.startsWith('before-update-')).sort();
  assert.equal(snapshots.length, 8);
  assert.deepEqual(applied(join(paths.backups, snapshots[7]!)), migrationNames().slice(0, 1));
  assert.match(events.join(''), /before_update_backup_cleanup_failed.*Old snapshot is locked.*EACCES/);
  assert.doesNotMatch(events.join(''), /before_update_backup_failed/);
});
