import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { migrateToLatest } from '@exposemcp/hub/db/migrate.ts';
import { providerCandidate } from '@exposemcp/hub/integrations/active-login-provider.ts';
import { type HubPaths, hubPaths } from '@exposemcp/hub/paths.ts';
import { type FakeWorkOs, startFakeWorkOs } from '@exposemcp/hub/testing/fake-workos.ts';
import { LocalIssuer } from '@exposemcp/hub/testing/local-oidc.ts';
import { readTestAudit } from '@exposemcp/hub/testing/read-test-audit.ts';
import Sqlite from 'better-sqlite3';
import { changeLoginProvider } from './change-login-provider.ts';
import { setUpHub } from './set-up-hub.ts';

const publicUrl = 'https://hub.example.com';
const hostname = 'hub.example.com';

interface ChangeFixture {
  paths: HubPaths;
  directory: string;
  workos: FakeWorkOs;
  issuer: LocalIssuer;
}

/** Uses a short socket path and real encrypted WorkOS settings. */
async function prepare(t: TestContext): Promise<ChangeFixture> {
  const directory = await mkdtemp(join('/tmp', 'provider-'));
  t.after(() => rm(directory, { recursive: true }));

  const paths = hubPaths(directory);
  const workos = await startFakeWorkOs(t);
  await setUpHub(paths, { publicUrl, ownerEmail: 'owner@example.com', workos: workos.settings }, workos.api);

  const issuer = new LocalIssuer(t);
  await issuer.setup(publicUrl);

  return { paths, directory, workos, issuer };
}

/** Serializes the schema and every table, including migration metadata and encrypted values. */
function snapshot(paths: HubPaths): Buffer {
  const database = new Sqlite(paths.database, { readonly: true });
  try {
    return database.serialize();
  } finally {
    database.close();
  }
}

/** Listens only on the temporary fixture's socket. */
async function listen(t: TestContext, paths: HubPaths): Promise<void> {
  const server = createServer((socket) => socket.destroy()).listen(paths.ownerSocket);
  t.after(() => {
    server.close();
  });

  await once(server, 'listening');
}

/** Makes the transaction fail after the provider settings and session password have been replaced. */
function failDuringReset(paths: HubPaths): void {
  const database = new Sqlite(paths.database);
  try {
    database.exec(`INSERT INTO users (id,email,created_at,updated_at) VALUES ('fixture','user@example.com','now','now');
      CREATE TRIGGER refuse_reset BEFORE UPDATE ON users BEGIN SELECT RAISE(ABORT, 'reset failed'); END;`);
  } finally {
    database.close();
  }
}

for (const [reason, message] of [
  ['running', /Hub is running/],
  ['started during confirmation', /Hub is running/],
  ['same identity', /hub integrations set workos/],
  ['failed settings', /OIDC|provider|discovery/i],
  ['wrong confirmation', /hostname did not match/],
  ['transaction failure', /reset failed/],
] as const) {
  test(`the complete database stays unchanged: ${reason}`, async (t) => {
    const { paths, issuer, workos } = await prepare(t);
    issuer.unavailable = reason === 'failed settings';
    if (reason === 'running') {
      await listen(t, paths);
    }

    if (reason === 'transaction failure') {
      failDuringReset(paths);
    }

    const before = snapshot(paths);
    const confirm = t.mock.fn(async () => {
      if (reason === 'started during confirmation') {
        await listen(t, paths);
      }

      return reason === 'wrong confirmation' ? `${hostname} ` : hostname;
    });

    await assert.rejects(
      changeLoginProvider(paths, {
        readCandidate: async () =>
          reason === 'same identity'
            ? providerCandidate('workos', workos.settings)
            : providerCandidate('oidc', issuer.settings),
        confirm,
        workosApi: workos.api,
      }),
      message,
    );

    assert.ok(snapshot(paths).equals(before));
    assert.equal(confirm.mock.callCount(), ['running', 'same identity', 'failed settings'].includes(reason) ? 0 : 1);
    assert.ok(!(await readTestAudit(paths.logs)).some((entry) => entry.event === 'login_provider_changed'));
  });
}

test('a migrated Hub without setup refuses before prompting or writing', async (t) => {
  const directory = await mkdtemp(join('/tmp', 'empty-hub-'));
  t.after(() => rm(directory, { recursive: true }));

  const paths = hubPaths(directory);
  const db = openDatabase(paths.database);
  await migrateToLatest(db);
  await db.destroy();
  const before = snapshot(paths);

  await assert.rejects(
    changeLoginProvider(paths, {
      readCandidate: async () => assert.fail('unexpected secret prompt'),
      confirm: async () => assert.fail('unexpected confirmation'),
    }),
    /hub setup/,
  );

  assert.ok(snapshot(paths).equals(before));
});

interface CliOutput {
  stdout: string;
  stderr: string;
  failed: boolean;
}

/** Sends both lines together to exercise buffering in a real CLI child. */
function runCli(directory: string, issuer: LocalIssuer, answer: string): Promise<CliOutput> {
  const { clientId, issuerUrl, clientSecret } = issuer.settings;
  const args = [
    fileURLToPath(new URL('../cli/main.ts', import.meta.url)),
    'login-provider',
    'change',
    '--provider',
    'oidc',
    '--issuer-url',
    issuerUrl,
    '--client-id',
    clientId,
  ];

  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      args,
      { env: { ...process.env, DATA_DIR: directory }, timeout: 15000 },
      (error, stdout, stderr) => resolve({ stdout, stderr, failed: !!error }),
    );

    child.stdin?.end(`${clientSecret}\n${answer}\n`);
  });
}

test('piped confirmation is exact and neither CLI nor audit reveals secrets', async (t) => {
  const { paths, directory, issuer, workos } = await prepare(t);
  const before = snapshot(paths);

  const refused = await runCli(directory, issuer, `${hostname} `);

  assert.ok(refused.failed);
  assert.match(refused.stderr, /hostname did not match/);
  assert.ok(snapshot(paths).equals(before));

  const result = await runCli(directory, issuer, hostname);
  const audit = (await readTestAudit(paths.logs)).filter((entry) => entry.event === 'login_provider_changed');

  assert.equal(result.failed, false);
  assert.match(result.stderr, /delete the old WorkOS application/);
  assert.match(result.stderr, /hub backup export/);
  assert.match(result.stdout, /1\. Start the Hub/);
  assert.equal(audit.length, 1);
  assert.deepEqual(audit[0]?.details, {
    previous: { name: 'workos', identity: workos.settings.authkitUrl },
    next: { name: 'oidc', identity: issuer.settings.issuerUrl },
  });

  const output = JSON.stringify({ refused, result, audit });
  for (const value of [issuer.settings.clientSecret, workos.settings.apiKey, 'owner@example.com']) {
    assert.ok(!output.includes(value));
  }
});
