import assert from 'node:assert/strict';
import type { SpawnSyncReturns } from 'node:child_process';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Pairing } from '@exposemcp/relay/pairing/pairing.ts';
import { readPairing } from '@exposemcp/relay/pairing/pairing.ts';
import { type RelayPaths, relayPaths } from '@exposemcp/relay/paths.ts';
import { createKeyPair, createPrivateFile, readBackup, writeBackup } from '@exposemcp/shared';
import { exportRelay, restoreRelay } from './backup.ts';

interface RelayBackupFixture {
  dir: string;
  paths: RelayPaths;
  restored: RelayPaths;
}

const PASSWORD = 'fake Relay backup password';
const SECRET = 'FAKE_RELAY_BACKUP_TEST_SECRET';
const password = async (): Promise<string> => PASSWORD;
const config = JSON.stringify({
  mcpServers: { fixture: { url: 'https://example.com/mcp', headers: { Authorization: '${FIXTURE_SECRET}' } } },
});

/** Creates a test directory that cannot use the installed Relay. */
async function setup(t: TestContext): Promise<RelayBackupFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'relay-backup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, paths: relayPaths(dir), restored: relayPaths(join(dir, 'restored')) };
}

/** Creates synthetic config, secrets and identity without pairing or running a service. */
async function fixtures(paths: RelayPaths): Promise<Pairing> {
  await writeFile(paths.config, config);
  await writeFile(paths.env, `FIXTURE_SECRET=${SECRET}\n`);
  const pairing: Pairing = {
    hubUrl: 'https://hub.example.com',
    relayId: 'relay-fixture',
    managementLevel: 'off',
    keyPair: await createKeyPair(),
    hubPublicKey: (await createKeyPair()).publicKey,
  };
  await createPrivateFile(paths.pairing, pairing);
  return pairing;
}

/** Starts a CLI subprocess only for backup operations with a temporary DATA_DIR. */
function backupCli(
  program: string,
  cwd: string,
  dataDir: string,
  args: string[],
  input: string = PASSWORD,
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [program, 'backup', ...args], {
    cwd,
    env: { ...process.env, DATA_DIR: dataDir },
    input: `${input}\n`,
    encoding: 'utf8',
    timeout: 20_000,
  });
}

test('round-trips Relay config, secrets and pairing and never overwrites an export', async (t) => {
  const { dir, paths, restored } = await setup(t);
  const pairing = await fixtures(paths);
  const file = await exportRelay(paths, join(dir, 'relay.age'), password);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const ciphertext = await readFile(file);
  assert.ok(!ciphertext.includes(Buffer.from(SECRET)));
  assert.ok(!ciphertext.includes(Buffer.from(pairing.keyPair.privateKey.d)));
  await assert.rejects(exportRelay(paths, file, password), /export file already exists/);
  assert.deepEqual(await readFile(file), ciphertext);
  assert.deepEqual(await restoreRelay(restored, file, false, password), {
    saved: null,
    warnings: [],
    skippedManagementLevel: null,
  });
  assert.equal(await readFile(restored.config, 'utf8'), config);
  assert.deepEqual(await readPairing(restored.pairing), pairing);
  const restoredFile = await exportRelay(restored, join(dir, 'restored.age'), password);
  const recovered = await readBackup(restoredFile, 'relay', PASSWORD);
  assert.equal(Buffer.from(recovered['.env']!, 'base64').toString(), `FIXTURE_SECRET=${SECRET}\n`);
  assert.equal((await stat(restored.pairing)).mode & 0o777, 0o600);
});

test('a restore never raises the management level, and says which level it skipped', async (t) => {
  const { dir, paths, restored } = await setup(t);
  const pairing = await fixtures(paths);
  await writeFile(paths.pairing, JSON.stringify({ ...pairing, managementLevel: 'all' }));
  const file = await exportRelay(paths, join(dir, 'relay.age'), password);
  assert.equal((await restoreRelay(restored, file, false, password)).skippedManagementLevel, 'all');
  assert.deepEqual(await readPairing(restored.pairing), pairing);
  await writeFile(paths.pairing, JSON.stringify({ ...pairing, managementLevel: 'url' }));
  assert.equal((await restoreRelay(paths, file, true, password)).skippedManagementLevel, 'all');
  assert.equal((await readPairing(paths.pairing))?.managementLevel, 'url');
  await writeFile(paths.pairing, JSON.stringify({ ...pairing, managementLevel: 'all' }));
  assert.equal((await restoreRelay(paths, file, true, password)).skippedManagementLevel, null);
  assert.equal((await readPairing(paths.pairing))?.managementLevel, 'all');
});

test('rejects wrong passwords, damaged files, invalid content and Hub exports without changing Relay data', async (t) => {
  const { dir, paths } = await setup(t);
  await fixtures(paths);
  const file = await exportRelay(paths, join(dir, 'relay.age'), password);
  await assert.rejects(
    restoreRelay(paths, file, true, async () => 'incorrect relay password'),
    /wrong or the file is damaged/,
  );
  const broken = join(dir, 'broken.age');
  await writeFile(broken, 'broken age fixture');
  await assert.rejects(restoreRelay(paths, broken, true, password), /wrong or the file is damaged/);
  const invalidConfig = join(dir, 'invalid.age');
  await writeBackup(invalidConfig, 'relay', { 'mcp.json': Buffer.from('{').toString('base64') }, PASSWORD);
  await assert.rejects(restoreRelay(paths, invalidConfig, true, password), /mcp.json is not valid JSON/);
  const wrongShape = join(dir, 'wrong-shape.age');
  await writeBackup(wrongShape, 'relay', { 'mcp.json': Buffer.from('{"mcpServers":[]}').toString('base64') }, PASSWORD);
  await assert.rejects(restoreRelay(paths, wrongShape, true, password), /mcpServers must be an object/);
  const otherKind = join(dir, 'hub.age');
  await writeBackup(
    otherKind,
    'hub',
    { 'hub.sqlite': '', 'encryption-key.json': '', 'hub-identity.json': '' },
    PASSWORD,
  );
  await assert.rejects(restoreRelay(paths, otherKind, true, password), /Hub export in the Relay/);
  assert.equal(await readFile(paths.config, 'utf8'), config);
  await assert.rejects(access(paths.backups));
});

test('exports only Relay files that exist, refuses empty data, and moves old files with --replace', async (t) => {
  const { dir, paths, restored } = await setup(t);
  const file = join(dir, 'relay.age');
  await assert.rejects(exportRelay(paths, file, password), /no Relay data/);
  await writeFile(paths.config, '{"mcpServers":{}}');
  await exportRelay(paths, file, password);
  await mkdir(join(dir, 'restored'));
  const previous = await fixtures(restored);
  await assert.rejects(restoreRelay(restored, file, false, password), /Add --replace/);
  assert.equal(await readFile(restored.config, 'utf8'), config);
  const { saved, warnings } = await restoreRelay(restored, file, true, password);
  assert.deepEqual(warnings, []);
  assert.ok(saved);
  assert.deepEqual((await readdir(saved)).sort(), ['.env', 'mcp.json', 'relay.json']);
  assert.equal(await readFile(join(saved, 'mcp.json'), 'utf8'), config);
  assert.deepEqual(await readPairing(join(saved, 'relay.json')), previous);
  assert.equal(await readFile(restored.config, 'utf8'), '{"mcpServers":{}}');
  assert.equal(await readPairing(restored.pairing), null);
  await assert.rejects(access(restored.env));
});

test('the built Relay file alone exports and restores outside the repository', async (t) => {
  const { dir, paths, restored } = await setup(t);
  const dataDir = join(dir, 'data');
  const isolated = join(dir, 'isolated');
  await mkdir(isolated);
  await mkdir(dataDir);
  const pairing = await fixtures(relayPaths(dataDir));
  const workspace = fileURLToPath(new URL('../../../../', import.meta.url));
  execFileSync('npm', ['run', 'build', '-w', '@exposemcp/relay'], {
    cwd: workspace,
    env: { ...process.env, DATA_DIR: dataDir },
    stdio: 'pipe',
  });
  const program = join(isolated, 'relay.mjs');
  await copyFile(fileURLToPath(new URL('../../dist/relay.mjs', import.meta.url)), program);
  assert.deepEqual(await readdir(isolated), ['relay.mjs']);
  const short = backupCli(program, isolated, dataDir, ['export'], 'too short');
  assert.equal(short.status, 1);
  assert.match(short.stderr, /at least 12 characters/);
  const exported = backupCli(program, isolated, dataDir, ['export', '--json']);
  assert.equal(exported.status, 0, exported.stderr);
  const { file, warning } = JSON.parse(exported.stdout);
  assert.match(file, /\/exposemcp-relay-.*\.age$/);
  assert.match(warning, /contains keys and secrets.*without the password/i);
  const result = backupCli(program, isolated, join(restored.config, '..'), ['restore', file]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Do not run two copies/);
  assert.deepEqual(await readPairing(restored.pairing), pairing);
  await assert.rejects(access(paths.program));
  for (const output of [short.stderr, exported.stdout, exported.stderr, result.stdout, result.stderr]) {
    assert.ok(!output.includes(PASSWORD) && !output.includes(SECRET) && !output.includes(pairing.keyPair.privateKey.d));
  }
});

test('restores Relay files and warns about affected MCPs in text and JSON', async (t) => {
  const { dir, paths, restored } = await setup(t);
  const pairing = await fixtures(paths);
  const content = JSON.stringify({
    mcpServers: {
      good: { url: 'https://example.com/mcp', headers: { Authorization: '${FIXTURE_SECRET}' } },
      'old-machine': { command: 'example', args: ['${BACKUP_TEST_ONLY_ON_OLD_MACHINE_5A69}'] },
      invalid: { url: SECRET },
    },
  });
  await writeFile(paths.config, content);
  const file = await exportRelay(paths, join(dir, 'relay.age'), password);
  const cli = fileURLToPath(new URL('./main.ts', import.meta.url));
  const text = backupCli(cli, dir, join(restored.config, '..'), ['restore', file]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(
    text.stdout,
    /Warning: MCP "old-machine": Missing environment variable BACKUP_TEST_ONLY_ON_OLD_MACHINE_5A69/,
  );
  assert.match(text.stdout, /Warning: MCP "invalid": MCP URL must be a valid HTTP or HTTPS URL/);
  assert.equal(await readFile(restored.config, 'utf8'), content);
  assert.deepEqual(await readPairing(restored.pairing), pairing);
  const exportedAgain = await exportRelay(restored, join(dir, 'restored.age'), password);
  assert.equal(
    (await readBackup(exportedAgain, 'relay', PASSWORD))['.env'],
    Buffer.from(`FIXTURE_SECRET=${SECRET}\n`).toString('base64'),
  );
  const json = backupCli(cli, dir, join(dir, 'json-restore'), ['restore', file, '--json']);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout).warnings, [
    {
      name: 'old-machine',
      message: 'Missing environment variable BACKUP_TEST_ONLY_ON_OLD_MACHINE_5A69 for MCP old-machine.',
    },
    { name: 'invalid', message: 'MCP URL must be a valid HTTP or HTTPS URL.' },
  ]);
  assert.doesNotMatch(text.stdout + text.stderr + json.stdout + json.stderr, new RegExp(SECRET));
});
