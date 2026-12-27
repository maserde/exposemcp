import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { exportRelay, restoreRelay } from '@exposemcp/relay/cli/backup.ts';
import { relayPaths } from '@exposemcp/relay/paths.ts';
import { Relay } from '@exposemcp/relay/relay.ts';
import { readBackup, writeBackup } from '@exposemcp/shared';
import pino from 'pino';
import { ManagedMcps } from './managed-mcps.ts';
import { configFileIdentity, type ManagedPart, type ProvenanceRecord, writeProvenance } from './managed-provenance.ts';

const local = 'must-not-send-env';
const ref = '$' + '{TOKEN}';
const password = async (): Promise<string> => 'test-archive-passphrase';

/** Runs an isolated server that records the credential sent during each connect. */
async function target(t: TestContext) {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    seen.push(String(request.headers.authorization));
    response.writeHead(403).end();
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { seen, url: `http://127.0.0.1:${address.port}` };
}

/** Creates a Relay fixture that may be started after any staged transaction state. */
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'relay-secret-state-'));
  const paths = relayPaths(dir);
  const log: string[] = [];
  const relay = new Relay({
    paths,
    env: {},
    pollIntervalMs: 35,
    logger: pino({ level: 'debug' }, { write: (line: string) => log.push(line) }),
  });
  t.after(async () => {
    await relay.close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(paths.env, `TOKEN=${local}\n`);
  return { relay, paths, dir, log };
}

/** Waits for the intended result without keeping timers alive after the test. */
async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await predicate()) {
      return;
    }
    await delay(10);
  }
  assert.fail('State did not arrive');
}

for (const state of [
  'before-add',
  'after-add',
  'before-replace',
  'after-replace',
  'before-remove',
  'after-remove',
] as const) {
  test(`loads the ${state} crash state without falling back to local secrets`, { timeout: 5000 }, async (t) => {
    const endpoint = await target(t);
    const { paths, relay, log } = await fixture(t);
    const old: ManagedPart = {
      entry: { url: `${endpoint.url}/old`, type: 'http', headers: { Authorization: ref } },
      secrets: { TOKEN: 'old-managed' },
    };
    const next: ManagedPart = {
      entry: { url: `${endpoint.url}/next`, type: 'http', headers: { Authorization: ref } },
      secrets: { TOKEN: 'new-managed' },
    };
    const active =
      state === 'before-add' || state === 'after-remove'
        ? undefined
        : state === 'after-add' || state === 'after-replace'
          ? next
          : old;
    const record: ProvenanceRecord = state.endsWith('replace')
      ? { ...next, previous: old }
      : state.endsWith('add')
        ? next
        : old;
    await writeFile(paths.config, JSON.stringify({ mcpServers: active ? { secured: active.entry } : {} }));
    await writeProvenance(paths.hubMcps, { mcps: { secured: record } });
    await relay.start();
    if (active) {
      await until(() => endpoint.seen.length > 0);
      assert.ok(endpoint.seen.every((value) => value === active.secrets?.TOKEN));
    } else {
      assert.deepEqual(endpoint.seen, []);
    }
    const saved = JSON.parse(await readFile(paths.hubMcps, 'utf8'));
    assert.equal(saved.mcps.secured?.previous, undefined);
    assert.equal(saved.mcps.secured?.secrets?.TOKEN, active?.secrets?.TOKEN);
    assert.doesNotMatch(log.join(''), /must-not-send-env|old-managed|new-managed/);
  });
}

for (const committed of [false, true]) {
  test(`selects the ${committed ? 'committed' : 'previous'} value for identical entry text`, {
    timeout: 5000,
  }, async (t) => {
    const endpoint = await target(t);
    const { paths, relay, dir } = await fixture(t);
    const entry = { url: endpoint.url, type: 'http' as const, headers: { Authorization: ref } };
    const text = JSON.stringify({ mcpServers: { secured: entry } });
    const temporary = join(dir, 'staged');
    await writeFile(paths.config, text);
    await writeFile(temporary, text);
    const commitFile = await configFileIdentity(temporary);
    assert.ok(commitFile);
    await writeProvenance(paths.hubMcps, {
      mcps: {
        secured: {
          entry,
          secrets: { TOKEN: 'next-secret' },
          previous: { entry, secrets: { TOKEN: 'previous-secret' } },
          commitFile,
        },
      },
    });
    if (committed) {
      await rename(temporary, paths.config);
    }
    await relay.start();
    await until(() => endpoint.seen.length > 0);
    assert.equal(endpoint.seen[0], committed ? 'next-secret' : 'previous-secret');
  });
}

test('backs up and restores secrets, clears old archive state, and rejects damaged ownership', {
  timeout: 20_000,
}, async (t) => {
  const { paths, dir } = await fixture(t);
  const entry = { url: 'http://127.0.0.1:1/', type: 'http' as const, headers: { Authorization: ref } };
  const config = JSON.stringify({ mcpServers: { secured: entry } });
  const ownership = { mcps: { secured: { entry, secrets: { TOKEN: 'managed-archive-marker' } } } };
  await writeFile(paths.config, config);
  await writeProvenance(paths.hubMcps, ownership);
  const file = await exportRelay(paths, join(dir, 'saved.age'), password);
  await rm(paths.hubMcps);
  const result = await restoreRelay(paths, file, true, password);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(JSON.parse(await readFile(paths.hubMcps, 'utf8')), ownership);
  assert.equal((await stat(paths.hubMcps)).mode & 0o777, 0o600);
  const old = join(dir, 'old.age');
  await writeBackup(
    old,
    'relay',
    { 'mcp.json': Buffer.from('{"mcpServers":{}}').toString('base64') },
    await password(),
  );
  await restoreRelay(paths, old, true, password);
  await assert.rejects(stat(paths.hubMcps), { code: 'ENOENT' });
  const damaged = join(dir, 'damaged.age');
  await writeBackup(
    damaged,
    'relay',
    {
      'mcp.json': Buffer.from(config).toString('base64'),
      'hub-mcps.json': Buffer.from('broken-secret-marker').toString('base64'),
    },
    await password(),
  );
  await assert.rejects(restoreRelay(paths, damaged, true, password), /hub-mcps\.json cannot be read/);
  assert.equal(await readFile(paths.config, 'utf8'), '{"mcpServers":{}}');
});

test('damaged ownership blocks references while unaffected MCPs still run', { timeout: 5000 }, async (t) => {
  const endpoint = await target(t);
  const { paths, relay, log } = await fixture(t);
  await mkdir(paths.hubMcps);
  await writeFile(
    paths.config,
    JSON.stringify({
      mcpServers: {
        withSecret: { url: endpoint.url, headers: { Authorization: ref } },
        safe: { url: endpoint.url, headers: { Authorization: 'no-reference' } },
      },
    }).replace('withSecret', 'with-secret'),
  );
  await relay.start();
  await until(() => endpoint.seen.includes('no-reference'));
  assert.ok(endpoint.seen.every((value) => value === 'no-reference'));
  assert.match(log.join(''), /hub-mcps\.json cannot be read/);
});

test('repeats cleanup after a write failure without discarding the committed entry', async (t) => {
  const { dir, log } = await fixture(t);
  const subdir = join(dir, 'metadata');
  await mkdir(subdir);
  const paths = relayPaths(subdir);
  const logger = pino({}, { write: (line: string) => log.push(line) });
  const manager = new ManagedMcps({
    paths,
    logger,
    env: {},
    apply: () => undefined,
    restoreIsActive: async () => false,
  });
  const entry = { url: 'https://example.invalid/next', type: 'http' as const };
  const saved = { mcps: { current: { entry, previous: { entry: { ...entry, url: 'https://example.invalid/old' } } } } };
  await writeProvenance(paths.hubMcps, saved);
  await chmod(subdir, 0o500);
  try {
    assert.deepEqual(await manager.cleanup(saved, { current: entry }, null, logger), saved);
    assert.match(log.join(''), /mcp_management_cleanup_failed/);
  } finally {
    await chmod(subdir, 0o700);
  }
  await manager.cleanup(saved, { current: entry }, null, logger);
  assert.deepEqual(JSON.parse(await readFile(paths.hubMcps, 'utf8')), { mcps: { current: { entry } } });
});

for (const damaged of ['mcp.json', 'hub-mcps.json'] as const) {
  test(`exports original ownership bytes when ${damaged} is damaged and refuses to restore it`, {
    timeout: 20_000,
  }, async (t) => {
    const { paths, dir } = await fixture(t);
    const damagedBytes = Buffer.from([0xff, 0, 0x41]);
    const validConfig = Buffer.from('{"mcpServers":{}}');
    const validOwnership = Buffer.from(
      '{ "mcps": { "old": { "entry": { "url": "https://example.invalid/", "type": "http" } } } }\n',
    );
    const config = damaged === 'mcp.json' ? damagedBytes : validConfig;
    const ownership = damaged === 'hub-mcps.json' ? damagedBytes : validOwnership;
    await writeFile(paths.config, config);
    await writeFile(paths.hubMcps, ownership);
    const file = await exportRelay(paths, join(dir, 'damaged-export.age'), password);
    const saved = await readBackup(file, 'relay', await password());
    assert.equal(saved['hub-mcps.json'], ownership.toString('base64'));
    assert.equal(saved['mcp.json'], config.toString('base64'));
    await assert.rejects(restoreRelay(paths, file, true, password));
    assert.deepEqual(await readFile(paths.hubMcps), ownership);
    assert.deepEqual(await readFile(paths.config), config);
  });
}

test('exports and restores a command entry with a bound secret', { timeout: 20_000 }, async (t) => {
  const { paths, dir } = await fixture(t);
  const entry = { command: '/does-not-exist/m4-archive', args: ['one arg'], env: { TOKEN: ref } };
  const provenance = { mcps: { command: { entry, secrets: { TOKEN: 'stdio-archive-secret' } } } };
  await writeFile(paths.config, JSON.stringify({ mcpServers: { command: entry } }));
  await writeProvenance(paths.hubMcps, provenance);
  const saved = await exportRelay(paths, join(dir, 'stdio.age'), password);
  await rm(paths.config);
  await rm(paths.hubMcps);
  const restored = await restoreRelay(paths, saved, true, password);
  assert.deepEqual(restored.warnings, []);
  assert.deepEqual(JSON.parse(await readFile(paths.config, 'utf8')), { mcpServers: { command: entry } });
  assert.deepEqual(JSON.parse(await readFile(paths.hubMcps, 'utf8')), provenance);
});
