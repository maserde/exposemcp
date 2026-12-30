import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { backUpDaily, migrateHubDatabase } from '@exposemcp/hub/db/backup-database.ts';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { createMigrator } from '@exposemcp/hub/db/migrate.ts';
import { createHub } from '@exposemcp/hub/hub.ts';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { exportHub } from '@exposemcp/hub/setup/hub-backup.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import { CallError, readBackup } from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';
import pino from 'pino';
import type { ActivityItem } from './activity-schema.ts';
import { ActivityStore, openActivity } from './activity-store.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
type TestResponse = Awaited<ReturnType<TestHub['owner']>>;
type ExposedMcp = Awaited<ReturnType<TestHub['expose']>>;

interface ActivityFixture extends TestHub {
  files: ExposedMcp;
  key: any;
  call: (name: string, token?: string) => Promise<TestResponse>;
}

const path = '/api/v1/activity';
const old = '2000-01-01T00:00:00.000Z';
const logger = pino({ level: 'silent' });

async function setup(t: TestContext): Promise<ActivityFixture> {
  const h = await startTestHub(t);
  await h.connectRelay('test', [online('files', ['read', 'fail', 'stop', 'write'])], async ({ tool }) => {
    if (tool === 'stop') {
      throw new CallError('cancelled', 'Synthetic cancellation');
    }
    return { isError: tool === 'fail', content: [{ type: 'text', text: 'fixture-output-93' }] };
  });
  const files = await h.expose('files');
  const key = (
    await h.owner('POST', '/api/v1/api-keys', {
      body: {
        name: 'sample',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        access: [{ mcpId: files.id }],
      },
    })
  ).body;
  const call = (name: string, token: string = key.key): Promise<TestResponse> =>
    h.mcp(files.hostname, token, 'tools/call', { name, arguments: { text: 'fixture-input-72' } });
  return { ...h, files, key, call };
}

function row(change: Partial<ActivityItem> = {}): Omit<ActivityItem, 'id'> {
  return {
    time: new Date().toISOString(),
    userEmail: 'reader@example.com',
    credentialId: 'crd_example',
    credentialName: 'Example',
    credentialType: 'oauth_grant',
    mcpId: 'mcp_example',
    mcp: 'files',
    mcpToolGroupId: null,
    mcpToolGroup: null,
    tool: 'read',
    result: 'success',
    code: null,
    durationMs: 12,
    requestId: 'example',
    ...change,
  };
}

test('activity version 2 keeps version 1 rows with null group fields', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'activity-upgrade-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = hubPaths(dir).activity;
  const previous = new Sqlite(file);
  previous.exec(`CREATE TABLE activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT NOT NULL, userEmail TEXT, credentialId TEXT NOT NULL,
    credentialName TEXT NOT NULL, credentialType TEXT NOT NULL, mcpId TEXT NOT NULL, mcp TEXT NOT NULL,
    tool TEXT NOT NULL, result TEXT NOT NULL, code TEXT, durationMs INTEGER NOT NULL, requestId TEXT NOT NULL
  );
  INSERT INTO activity VALUES (7, '${old}', NULL, 'key', 'script', 'api_key', 'real', 'files', 'read',
    'success', NULL, 4, 'before');
  PRAGMA user_version = 1;`);
  previous.close();

  const store = openActivity(file, logger);
  assert.ok(store);
  t.after(() => store.close());

  assert.deepEqual(store.list({ limit: 10 }).items, [
    {
      id: 'act_7',
      time: old,
      userEmail: null,
      credentialId: 'key',
      credentialName: 'script',
      credentialType: 'api_key',
      mcpId: 'real',
      mcp: 'files',
      tool: 'read',
      result: 'success',
      code: null,
      durationMs: 4,
      requestId: 'before',
      mcpToolGroupId: null,
      mcpToolGroup: null,
    },
  ]);
});

test('captures every tool outcome and uses the current listed email without storing payloads', async (t) => {
  const h = await setup(t);
  h.workos.state.users.push({ id: 'user_test', email: 'READER@example.com', email_verified: true });
  assert.equal(
    (await h.owner('POST', '/api/v1/users', { body: { email: 'reader@example.com', mcpIds: [h.files.id] } })).status,
    201,
  );
  const token = await h.tokens.issue(h.files.hostname, { sub: 'user_test' });

  assert.equal((await h.mcp(h.files.hostname, token, 'tools/list')).status, 200);
  const client = (await h.owner('GET', '/api/v1/clients')).body.items[0];

  const db = openDatabase(h.paths.database);
  t.after(() => db.destroy());
  await db.updateTable('credentials').set({ user_email: 'older@example.com' }).where('id', '=', client.id).execute();
  const success = await h.call('read', token);
  const failed = await h.call('fail');
  const denied = await h.call('not-granted', token);
  const cancelled = await h.call('stop');
  assert.equal(success.body.result.content[0].text, 'fixture-output-93');
  const items = (await h.owner('GET', path)).body.items as ActivityItem[];
  assert.equal(items.length, 4);
  for (const [response, result, code, actor, email] of [
    [success, 'success', null, client, 'reader@example.com'],
    [failed, 'failed', null, h.key, null],
    [denied, 'denied', 'tool_not_found', client, 'reader@example.com'],
    [cancelled, 'cancelled', 'cancelled', h.key, null],
  ] as const) {
    const item = items.find(({ requestId }) => requestId === response.headers['x-request-id']);
    assert.ok(item);
    assert.deepEqual(
      [item.result, item.code, item.credentialId, item.credentialName, item.userEmail, item.mcpId, item.mcp],
      [result, code, actor.id, actor.name, email, h.files.id, 'files'],
    );
  }
  assert.doesNotMatch(JSON.stringify(items), /fixture-input-72|fixture-output-93|Synthetic cancellation/);
  for (const suffix of ['', '-wal']) {
    assert.doesNotMatch(
      (await readFile(h.paths.activity + suffix)).toString(),
      /fixture-input-72|fixture-output-93|Synthetic cancellation/,
    );
  }
});

test('activity and last-use write failures log the real cause and preserve the answer', async (t) => {
  const h = await setup(t);
  const activity = new Sqlite(h.paths.activity);
  const main = new Sqlite(h.paths.database);
  t.after(() => {
    activity.close();
    main.close();
  });
  activity.exec(
    "CREATE TRIGGER reject_activity BEFORE INSERT ON activity BEGIN SELECT raise(ABORT, 'activity fixture failure'); END",
  );
  main.exec(
    "CREATE TRIGGER reject_last_use BEFORE UPDATE OF last_used_at ON credentials BEGIN SELECT raise(ABORT, 'last-use fixture failure'); END",
  );
  const result = await h.call('read');
  assert.equal(result.body.result.content[0].text, 'fixture-output-93');
  const requestId = result.headers['x-request-id'];
  for (const [event, message] of [
    ['activity_save_failed', 'activity fixture failure'],
    ['credential_last_used_failed', 'last-use fixture failure'],
  ]) {
    assert.ok(
      h.events.some((item) => item.event === event && item.requestId === requestId && item.error.message === message),
    );
  }
  assert.deepEqual((await h.owner('GET', path)).body.items, []);
});

test('last use is throttled atomically without changing updatedAt or counting refused requests', async (t) => {
  const h = await setup(t);
  const get = async (): Promise<any> => (await h.owner('GET', `/api/v1/api-keys/${h.key.id}`)).body;
  assert.equal((await get()).lastUsedAt, null);

  await h.logIn();
  const token = await h.tokens.issue(h.files.hostname);
  const [client] = (await h.owner('GET', '/api/v1/clients')).body.items;
  const body = { status: 'revoked' };
  assert.equal((await h.owner('PATCH', `/api/v1/clients/${client.id}`, { body })).status, 200);

  assert.equal((await h.mcp(h.files.hostname, token, 'tools/list')).status, 403);

  assert.equal((await h.owner('GET', '/api/v1/clients')).body.items[0].lastUsedAt, null);
  assert.equal((await h.mcp(h.files.hostname, 'invalid', 'tools/list')).status, 401);
  assert.equal((await get()).lastUsedAt, null);

  await h.call('read');
  const first = await get();
  assert.ok(first.lastUsedAt);
  await h.call('read');
  assert.equal((await get()).lastUsedAt, first.lastUsedAt);
  const db = new Sqlite(h.paths.database);
  t.after(() => db.close());
  db.prepare('UPDATE credentials SET last_used_at = ? WHERE id = ?').run(old, h.key.id);
  db.exec(
    'CREATE TABLE writes (id TEXT); CREATE TRIGGER count_usage AFTER UPDATE OF last_used_at ON credentials BEGIN INSERT INTO writes VALUES (new.id); END',
  );
  await Promise.all(Array.from({ length: 8 }, () => h.call('read')));
  assert.deepEqual(db.prepare('SELECT id FROM writes').all(), [{ id: h.key.id }]);
  assert.notEqual((await get()).lastUsedAt, old);
  assert.equal((await get()).updatedAt, first.updatedAt);
});

test('pages equal timestamps and combines filters in SQL even with new calls between pages', async (t) => {
  const h = await startTestHub(t);
  const store = openActivity(h.paths.activity, logger)!;
  t.after(() => store.close());
  const time = '2026-01-01T12:00:00.000Z';
  for (const requestId of ['a', 'b', 'c']) {
    store.record(row({ time, requestId }));
  }
  for (const change of [
    { userEmail: 'someone@example.com' },
    { credentialId: 'crd_alt' },
    { mcpId: 'mcp_alt' },
    { result: 'failed' as const },
    { time: '2025-12-31T23:59:59.999Z' },
    { time: '2026-01-02T00:00:00.000Z' },
  ]) {
    store.record(row({ time, requestId: 'excluded', ...change }));
  }
  const filters = {
    userEmail: 'READER@example.com',
    credentialId: 'crd_example',
    mcpId: 'mcp_example',
    result: 'success',
    from: '2026-01-01T00:00:00.000Z',
    to: '2026-01-02T00:00:00.000Z',
  };
  const query = `?${new URLSearchParams(filters)}`;
  const first = (await h.owner('GET', `${path + query}&limit=2`)).body;
  assert.deepEqual(
    first.items.map(({ requestId }: ActivityItem) => requestId),
    ['c', 'b'],
  );
  assert.equal(first.nextCursor, first.items[1].id);
  store.record(row({ time, requestId: 'new' }));
  const next = (await h.owner('GET', `${path + query}&limit=2&cursor=${first.nextCursor}`)).body;
  assert.deepEqual(
    next.items.map(({ requestId }: ActivityItem) => requestId),
    ['a'],
  );
  assert.equal(next.nextCursor, null);
  for (const field of Object.keys(filters) as (keyof typeof filters)[]) {
    const { [field]: _, ...rest } = filters;
    const { body } = await h.owner('GET', `${path}?${new URLSearchParams(rest)}`);
    assert.equal(body.items.length, 5, field);
  }
  assert.equal((await h.owner('GET', `${path}?result=bad`)).status, 422);
  assert.equal((await h.visitor('GET', path)).status, 401);
});

test('activity prefers user and credential indexes over MCP, and all three over result', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'activity-query-plan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'activity.sqlite');
  await openActivity(file, logger)!.close();
  let query = '';
  const db = new Sqlite(file, {
    verbose(sql: unknown): void {
      if (typeof sql === 'string' && sql.startsWith('SELECT')) {
        query = sql;
      }
    },
  });
  const store = new ActivityStore(db);
  t.after(() => store.close());
  store.record(row());
  for (const [filters, index] of [
    [{ userEmail: 'unknown@example.com', result: 'success' }, 'activity_user'],
    [{ credentialId: 'crd_unknown', result: 'success' }, 'activity_credential'],
    [{ userEmail: 'unknown@example.com', mcpId: 'mcp_example', result: 'success' }, 'activity_user'],
    [{ credentialId: 'crd_unknown', mcpId: 'mcp_example' }, 'activity_credential'],
    [{ mcpId: 'mcp_example', result: 'denied' }, 'activity_mcp'],
    [{ result: 'denied' }, 'activity_result'],
  ] as const) {
    assert.deepEqual(store.list({ limit: 50, ...filters }).items, []);
    const plan = db.prepare<[], { detail: string }>(`EXPLAIN QUERY PLAN ${query}`).all();
    assert.ok(
      plan.some(({ detail }) => detail.includes(`USING INDEX ${index} (`)),
      JSON.stringify(plan),
    );
  }
});

test('cleanup removes old activity before trimming in batches', async (t) => {
  const h = await startTestHub(t);
  const store = openActivity(h.paths.activity, logger)!;
  t.after(() => store.close());
  for (let i = 0; i < 1001; i++) {
    store.record(row({ time: old }));
  }
  for (let i = 0; i < 4; i++) {
    store.record(row({ requestId: String(i) }));
  }
  await store.cleanup(30, 2);
  assert.deepEqual(
    store.list({ limit: 10 }).items.map(({ requestId }) => requestId),
    ['3', '2'],
  );
});

test('startup quarantines corruption, ignores unknown migrations and refuses invalid retention before cleanup', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'activity-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = hubPaths(dir);
  await mkdir(paths.logs);
  const events: Record<string, any>[] = [];
  const capture = pino(
    { serializers: { error: pino.stdSerializers.err } },
    { write: (line) => void events.push(JSON.parse(line)) },
  );
  const invalidFile = 'not a database';
  await writeFile(paths.activity, invalidFile);
  await writeFile(`${paths.activity}.damaged`, 'old damage');
  await writeFile(`${paths.activity}.damaged-wal`, 'old sidecar');
  await assert.rejects(createHub({ paths, logger: capture, activityDays: 0 }), /ACTIVITY_DAYS/);
  assert.equal(await readFile(paths.activity, 'utf8'), invalidFile);
  const recovered = await createHub({ paths, logger: capture });
  assert.equal((await recovered.ownerServer.inject(path)).statusCode, 200);
  assert.equal(await readFile(`${paths.activity}.damaged`, 'utf8'), invalidFile);
  assert.equal((await stat(paths.activity)).mode & 0o777, 0o600);
  assert.ok(events.some(({ event, error }) => event === 'activity_database_damaged' && error.code === 'SQLITE_NOTADB'));
  await recovered.close();
  const future = new Sqlite(paths.activity);
  future.pragma('user_version = 99');
  future.close();
  const before = await readFile(paths.activity);
  const unavailable = await createHub({ paths, logger: capture });
  assert.equal((await unavailable.ownerServer.inject(path)).json().code, 'activity_unavailable');
  await unavailable.close();
  assert.deepEqual(await readFile(paths.activity), before);
  await rm(paths.activity);
  await mkdir(paths.activity);
  const cannotOpen = await createHub({ paths, logger: capture });
  assert.equal((await cannotOpen.ownerServer.inject(path)).statusCode, 503);
  await cannotOpen.close();
  assert.ok((await stat(paths.activity)).isDirectory());
});

test('startup quarantines a damaged data page even when the SQLite header is intact', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'activity-damaged-page-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = hubPaths(dir);
  await mkdir(paths.logs);
  const seeded = openActivity(paths.activity, logger)!;
  await seeded.close();
  const db = new Sqlite(paths.activity);
  const insert = db.prepare(`INSERT INTO activity
    (time, credentialId, credentialName, credentialType, mcpId, mcp, tool, result, durationMs, requestId)
    VALUES (?, 'crd_sample', 'Example', 'api_key', 'mcp_sample', 'files', 'read', 'success', 1, ?)`);
  db.transaction(() => {
    for (let i = 0; i < 2000; i++) {
      insert.run(new Date().toISOString(), `sample-${i}`);
    }
  })();
  const { pageno, pgsize } = db
    .prepare(`SELECT pageno, pgsize FROM dbstat
    WHERE name = 'activity' AND pagetype = 'leaf' ORDER BY pageno LIMIT 1 OFFSET 15`)
    .get() as { pageno: number; pgsize: number };
  db.close();
  const bytes = await readFile(paths.activity);
  const offset = (pageno - 1) * pgsize;
  assert.ok(offset > pgsize && offset + pgsize < bytes.length);
  bytes.fill(0, offset, offset + pgsize);
  await writeFile(paths.activity, bytes);
  const check = new Sqlite(paths.activity, { readonly: true });
  try {
    assert.equal(check.pragma('user_version', { simple: true }), 2);
  } finally {
    check.close();
  }
  const events: { event?: string; error?: { message?: string } }[] = [];
  const capture = pino(
    { serializers: { error: pino.stdSerializers.err } },
    { write: (line) => void events.push(JSON.parse(line)) },
  );
  const hub = await createHub({ paths, logger: capture });
  t.after(() => hub.close());
  const response = await hub.ownerServer.inject(path);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().items.length, 0);
  assert.deepEqual(await readFile(`${paths.activity}.damaged`), bytes);
  assert.ok(events.some(({ event, error }) => event === 'activity_database_damaged' && error?.message));
});

test('the daily backup and encrypted export exclude activity', async (t) => {
  const h = await setup(t);
  await h.call('read');
  assert.equal((await h.owner('GET', path)).body.items.length, 1);
  await backUpDaily(h.paths, logger, new Date('2030-01-01T00:00:00.000Z'));
  const daily = new Sqlite(join(h.paths.backups, 'daily-2030-01-01.sqlite'), { readonly: true });
  t.after(() => daily.close());
  assert.equal(daily.prepare("SELECT name FROM sqlite_schema WHERE name = 'activity'").get(), undefined);
  const password = 'test-fixture-only';
  const file = await exportHub(h.paths, password);
  const archive = await readBackup(file, 'hub', password);
  assert.deepEqual(Object.keys(archive).sort(), ['encryption-key.json', 'hub-identity.json', 'hub.sqlite']);
  assert.ok((await readdir(h.paths.backups)).every((name) => !name.startsWith('activity')));
});

test('the pre-update snapshot only contains the main database', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'activity-upgrade-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = hubPaths(dir);
  const activity = openActivity(paths.activity, logger)!;
  activity.record(row());
  await activity.close();
  const legacy = openDatabase(paths.database);
  try {
    // "access group" is the old name of "MCP tool group" (BE-90). This test uses the released migration ID.
    const result = await createMigrator(legacy).migrateTo('006_access_groups');
    assert.equal(result.error, undefined);
    await legacy.insertInto('settings').values({ name: 'fixture', value: 'old value', updated_at: old }).execute();
  } finally {
    await legacy.destroy();
  }
  const before = await readFile(paths.activity);
  const migrated = await migrateHubDatabase(paths, logger);
  await migrated.destroy();
  const backup = (await readdir(paths.backups)).find((name) => name.startsWith('before-update-'));
  assert.ok(backup);
  const snapshot = new Sqlite(join(paths.backups, backup), { readonly: true });
  try {
    assert.equal(snapshot.prepare("SELECT name FROM sqlite_schema WHERE name = 'activity'").get(), undefined);
    assert.deepEqual(snapshot.prepare("SELECT value FROM settings WHERE name = 'fixture'").get(), {
      value: 'old value',
    });
  } finally {
    snapshot.close();
  }
  assert.deepEqual(await readFile(paths.activity), before);
});
