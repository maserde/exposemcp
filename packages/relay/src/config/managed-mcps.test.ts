import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { type Pairing, saveManagementLevel } from '@exposemcp/relay/pairing/pairing.ts';
import { relayPaths } from '@exposemcp/relay/paths.ts';
import { Relay } from '@exposemcp/relay/relay.ts';
import {
  authenticateSchema,
  createEncryptionKey,
  createKeyPair,
  createNonce,
  encryptMcpSecret,
  type ManagedResult,
  type ManageOperation,
  receiveMessage,
  relayMessageSchema,
  replacePrivateFile,
  sendMessage,
  signManageProof,
  signProof,
} from '@exposemcp/shared';
import pino from 'pino';
import { type WebSocket, WebSocketServer } from 'ws';
import { ManagedMcps } from './managed-mcps.ts';
import { readProvenance, writeProvenance } from './managed-provenance.ts';
import { parseMcpConfig } from './parse-mcp-config.ts';

const reference = '$' + '{EXAMPLE}';
const entry = {
  url: 'http://127.0.0.1:1/relay-address-marker',
  type: 'http',
  headers: { Sample: 'relay-header-marker' },
};

/** Creates an isolated Relay filesystem and captures its structured logs. */
async function disk(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'managed-relay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = relayPaths(dir);
  const keys = await createKeyPair();
  const log: string[] = [];
  const logger = pino({ level: 'debug' }, { write: (line: string) => log.push(line) });
  return { dir, paths, keys, log, logger };
}

/** Speaks the protocol directly to the Relay without Hub API validation. */
async function connect(t: TestContext, level: 'off' | 'url' | 'all') {
  const fixture = await disk(t);
  const { paths, keys, logger } = fixture;
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  t.after(() => {
    for (const peer of server.clients) {
      peer.terminate();
    }
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const relayId = 'test-relay';
  const pairing: Pairing = {
    relayId,
    hubUrl: `http://127.0.0.1:${address.port}`,
    keyPair: await createKeyPair(),
    hubPublicKey: keys.publicKey,
    managementLevel: level,
  };
  await replacePrivateFile(paths.pairing, pairing);
  const relay = new Relay({ paths, env: {}, logger, pollIntervalMs: 100 });
  t.after(() => relay.close());
  const connected = once(server, 'connection');
  await relay.start();
  const [socket] = (await connected) as [WebSocket];
  const hubNonce = createNonce();
  const auth = receiveMessage(socket, authenticateSchema, 2000);
  sendMessage(socket, { type: 'challenge', protocolVersion: 1, nonce: hubNonce });
  const { nonce: relayNonce } = await auth;
  const proof = await signProof(keys, {
    issuer: 'hub',
    audience: relayId,
    purpose: 'hub_connect',
    hubNonce,
    relayNonce,
  });
  const initial = receiveMessage(socket, relayMessageSchema, 2000);
  sendMessage(socket, { type: 'authenticated', proof, keyChanges: [] });
  const list = await initial;
  assert.equal(list.type, 'mcps');
  assert.ok(list.encryptionKey);
  const encryptionKey = list.encryptionKey.publicKey;
  let count = 0;
  const pending = new Map<string, (result: ManagedResult) => void>();
  socket.on('message', (data) => {
    const message = relayMessageSchema.parse(JSON.parse(data.toString()));
    if (message.type === 'managed') {
      pending.get(message.id)?.(message.result);
      pending.delete(message.id);
    }
  });
  /** Signs the requested operation, optionally sending different text after signing. */
  const frame = async (operation: ManageOperation, alter = false) => {
    const id = `op-${++count}`;
    const requestId = `request-${count}`;
    const change = JSON.stringify(operation);
    return {
      type: 'manage',
      id,
      requestId,
      change: alter ? `${change} ` : change,
      proof: await signManageProof(keys, { relayId, hubNonce, relayNonce, id, requestId, change }),
    };
  };
  /** Runs a signed operation and resolves only for its matching response. */
  const run = async (operation: ManageOperation): Promise<ManagedResult> => {
    const message = await frame(operation);
    return new Promise((resolve) => {
      pending.set(message.id, resolve);
      sendMessage(socket, message);
    });
  };
  return { ...fixture, socket, run, frame, encryptionKey, relayId };
}

/** Identifies one written version of a file. An inode number alone is not enough, because Linux can use it again. */
async function fileVersion(file: string): Promise<string> {
  const { ino, mtimeNs, ctimeNs } = await stat(file, { bigint: true });
  return [ino, mtimeNs, ctimeNs].join(':');
}

/** Asserts success and returns a non-null configuration for the next operation. */
function configured(result: ManagedResult) {
  assert.equal(result.status, 'done');
  assert.ok(result.configuration);
  return result.configuration;
}

for (const level of ['off', 'url', 'all'] as const) {
  test(`checks all URL actions directly on a Relay at level ${level}`, { timeout: 8000 }, async (t) => {
    const { paths, log, run } = await connect(t, level);
    const name = 'constructor';
    if (level === 'off') {
      for (const action of ['add', 'read', 'replace', 'remove'] as const) {
        const revision = '0'.repeat(64);
        const operation =
          action === 'add'
            ? { action, name, entry }
            : action === 'replace'
              ? { action, name, entry, expectedRevision: revision }
              : action === 'remove'
                ? { action, name, expectedRevision: revision }
                : { action, name };
        assert.deepEqual(await run(operation), { status: 'refused', code: 'not_allowed' });
      }
      return;
    }
    assert.deepEqual(await run({ action: 'read', name }), { status: 'refused', code: 'not_found' });
    const added = configured(await run({ action: 'add', name, entry }));
    assert.deepEqual(added.entry, entry);
    assert.deepEqual(configured(await run({ action: 'read', name })), added);
    assert.equal((await stat(paths.config)).mode & 0o777, 0o600);
    assert.deepEqual(await run({ action: 'add', name, entry }), { status: 'refused', code: 'name_taken' });
    assert.deepEqual(
      await run({ action: 'add', name: 'reference', entry: { ...entry, url: `https://${reference}.invalid/mcp` } }),
      {
        status: 'refused',
        code: 'invalid',
      },
    );
    await writeFile(
      paths.config,
      JSON.stringify({
        other: true,
        mcpServers: {
          [name]: { ...entry, headers: { Example: 'local-marker' } },
          command: { command: 'no-test-program' },
          damaged: { nope: 1 },
        },
        last: 7,
      }),
    );
    const hidden = configured(await run({ action: 'read', name }));
    assert.equal(hidden.hidden, true);
    assert.equal(hidden.entry, null);
    assert.deepEqual(hidden.headerNames, ['Example']);
    for (const blocked of ['command', 'damaged']) {
      const result = await run({ action: 'read', name: blocked });
      if (level === 'url') {
        assert.deepEqual(result, { status: 'refused', code: 'not_allowed' });
        assert.deepEqual(await run({ action: 'replace', name: blocked, entry, expectedRevision: hidden.revision }), {
          status: 'refused',
          code: 'not_allowed',
        });
        assert.deepEqual(await run({ action: 'remove', name: blocked, expectedRevision: hidden.revision }), {
          status: 'refused',
          code: 'not_allowed',
        });
      } else {
        const current = configured(result);
        assert.equal(current.hidden, true);
        assert.equal(current.entry, null);
        assert.equal(current.transport, blocked === 'command' ? 'stdio' : null);
        assert.deepEqual(current.envNames, []);
      }
      assert.deepEqual(await run({ action: 'add', name: blocked, entry }), { status: 'refused', code: 'name_taken' });
    }
    assert.deepEqual(await run({ action: 'replace', name, entry, expectedRevision: added.revision }), {
      status: 'refused',
      code: 'changed',
    });
    const other = { ...entry, type: 'sse' };
    const replaced = configured(
      await run({ action: 'replace', name, entry: other, expectedRevision: hidden.revision }),
    );
    assert.equal(replaced.transport, 'sse');
    const patched = JSON.parse(await readFile(paths.config, 'utf8'));
    assert.deepEqual(Object.keys(patched), ['other', 'mcpServers', 'last']);
    assert.deepEqual(Object.keys(patched.mcpServers), [name, 'command', 'damaged']);
    assert.deepEqual(await run({ action: 'remove', name, expectedRevision: replaced.revision }), {
      status: 'done',
      configuration: null,
    });
    assert.deepEqual(JSON.parse(await readFile(paths.hubMcps, 'utf8')), { mcps: {} });
    await saveManagementLevel(paths.pairing, 'off');
    assert.deepEqual(await run({ action: 'add', name, entry }), { status: 'refused', code: 'not_allowed' });
    assert.doesNotMatch(log.join(''), /relay-address-marker|relay-header-marker|local-marker/);
  });
}

for (const replay of [true, false]) {
  test(`closes without answering a ${replay ? 'replayed ID' : 'changed proof text'}`, { timeout: 8000 }, async (t) => {
    const { socket, frame, paths, log } = await connect(t, 'url');
    const message = await frame({ action: 'read', name: 'missing' }, !replay);
    if (replay) {
      const answer = receiveMessage(socket, relayMessageSchema, 2000);
      sendMessage(socket, message);
      assert.equal((await answer).type, 'managed');
    }
    const closed = once(socket, 'close');
    const answers: unknown[] = [];
    socket.on('message', (data) => answers.push(JSON.parse(data.toString())));
    sendMessage(socket, message);
    await closed;
    assert.deepEqual(answers, []);
    assert.match(log.join(''), /hub_management_proof_rejected/);
    await assert.rejects(stat(paths.config), { code: 'ENOENT' });
  });
}

test('preserves a config symlink and its target mode; refuses damaged config or provenance', {
  timeout: 8000,
}, async (t) => {
  const { dir, paths, run } = await connect(t, 'url');
  const name = 'files';
  const target = join(dir, 'local-settings');
  await writeFile(target, '{private-broken-marker');
  await symlink(target, paths.config);
  assert.deepEqual(await run({ action: 'add', name, entry }), { status: 'refused', code: 'failed' });
  await writeFile(target, '{"mcpServers":{}}');
  await chmod(target, 0o640);
  await mkdir(paths.hubMcps);
  assert.deepEqual(await run({ action: 'add', name, entry }), { status: 'refused', code: 'failed' });
  assert.equal(await readFile(target, 'utf8'), '{"mcpServers":{}}');
  await rm(paths.hubMcps, { recursive: true });
  configured(await run({ action: 'add', name, entry }));
  assert.equal((await lstat(paths.config)).isSymbolicLink(), true);
  assert.equal((await stat(target)).mode & 0o777, 0o640);
  assert.deepEqual(
    (await readdir(dir)).filter((name) => name.endsWith('.next')),
    [],
  );
});

test('does not overwrite an intervening edit or commit while restore is active', async (t) => {
  const { paths, keys, logger } = await disk(t);
  const pairing: Pairing = {
    relayId: 'relay',
    hubUrl: 'http://localhost',
    keyPair: keys,
    hubPublicKey: keys.publicKey,
    managementLevel: 'url',
  };
  await replacePrivateFile(paths.pairing, pairing);
  const text = '{"mcpServers":{},"edited":true}';
  let checks = 0;
  const manager = new ManagedMcps({
    paths,
    env: {},
    logger,
    apply: () => assert.fail('must not apply'),
    restoreIsActive: async () => {
      if (++checks === 2) {
        await writeFile(paths.config, text);
      }
      return false;
    },
  });
  const request = {
    requestId: 'test',
    hubPublicKey: keys.publicKey,
    operation: { action: 'add' as const, name: 'local', entry },
  };
  assert.deepEqual(await manager.run(pairing, request, true), { status: 'refused', code: 'failed' });
  checks = 0;
  assert.deepEqual(await manager.run(pairing, request, false), { status: 'refused', code: 'changed' });
  assert.equal(await readFile(paths.config, 'utf8'), text);
  assert.equal(await readFile(paths.hubMcps, 'utf8'), '{"mcps":{}}');
});

test('serializes simultaneous changes and refuses a replace without an entry', { timeout: 8000 }, async (t) => {
  const { run, paths } = await connect(t, 'url');
  const name = 'simultaneous';
  const original = configured(await run({ action: 'add', name, entry }));
  const expectedRevision = original.revision;
  const malformed = { action: 'replace' as const, name, expectedRevision };
  assert.deepEqual(await run(malformed as ManageOperation), { status: 'refused', code: 'invalid' });
  assert.deepEqual(configured(await run({ action: 'read', name })), original);
  const results = await Promise.all([
    run({ ...malformed, entry: { ...entry, url: 'http://127.0.0.1:1/first' } }),
    run({ ...malformed, entry: { ...entry, url: 'http://127.0.0.1:1/second' } }),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), ['done', 'refused']);
  assert.deepEqual(
    results.find(({ status }) => status === 'refused'),
    { status: 'refused', code: 'changed' },
  );
  const state = JSON.parse(await readFile(paths.config, 'utf8'));
  assert.match(state.mcpServers[name].url, /\/(first|second)$/);
});

test('keeps a dangling config symlink when adding its first MCP', { timeout: 8000 }, async (t) => {
  const { run, dir, paths } = await connect(t, 'url');
  const target = join(dir, 'missing-config');
  await symlink('missing-config', paths.config);
  configured(await run({ action: 'add', name: 'demo', entry }));
  assert.equal((await lstat(paths.config)).isSymbolicLink(), true);
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), { mcpServers: { demo: entry } });
});

test('reads, repairs, and removes URL entries with missing variables', { timeout: 8000 }, async (t) => {
  const { paths, run } = await connect(t, 'url');
  const local = { url: reference, headers: { 'X-Local': reference } };
  await writeFile(paths.config, JSON.stringify({ mcpServers: { repair: local, uninstall: local } }));
  const hidden = configured(await run({ action: 'read', name: 'repair' }));
  assert.equal(hidden.hidden, true);
  assert.equal(hidden.entry, null);
  assert.deepEqual(hidden.headerNames, ['X-Local']);
  assert.deepEqual(await run({ action: 'replace', name: 'repair', expectedRevision: hidden.revision, entry: local }), {
    status: 'refused',
    code: 'invalid',
  });
  const repaired = configured(
    await run({ action: 'replace', name: 'repair', expectedRevision: hidden.revision, entry }),
  );
  assert.deepEqual(repaired.entry, entry);
  assert.deepEqual(await run({ action: 'remove', name: 'uninstall', expectedRevision: repaired.revision }), {
    status: 'done',
    configuration: null,
  });
  assert.deepEqual(JSON.parse(await readFile(paths.config, 'utf8')), { mcpServers: { repair: entry } });
});

test('rolls back provenance on rename failure and keeps a committed change if apply fails', async (t) => {
  const { dir, paths, keys, logger, log } = await disk(t);
  const pairing: Pairing = {
    relayId: 'relay',
    hubUrl: 'http://localhost',
    keyPair: keys,
    hubPublicKey: keys.publicKey,
    managementLevel: 'url',
  };
  await replacePrivateFile(paths.pairing, pairing);
  const previous = '{"mcpServers":{}}';
  await writeFile(paths.config, previous);
  let checks = 0;
  let breakRename = true;
  const manager = new ManagedMcps({
    paths,
    env: {},
    logger,
    apply: (): never => {
      throw new Error('private apply cause');
    },
    restoreIsActive: async (): Promise<boolean> => {
      if (++checks === 2 && breakRename) {
        const staged = (await readdir(dir)).find((name) => name.startsWith('mcp.json.') && name.endsWith('.next'));
        assert.ok(staged);
        await rm(join(dir, staged));
      }
      return false;
    },
  });
  const request = {
    requestId: 'commit-test',
    hubPublicKey: keys.publicKey,
    operation: { action: 'add' as const, name: 'commit', entry },
  };
  assert.deepEqual(await manager.run(pairing, request, false), { status: 'refused', code: 'failed' });
  assert.equal(await readFile(paths.config, 'utf8'), previous);
  assert.equal(await readFile(paths.hubMcps, 'utf8'), '{"mcps":{}}');
  breakRename = false;
  assert.deepEqual(configured(await manager.run(pairing, request, false)).entry, entry);
  assert.match(log.join(''), /mcp_management_apply_failed/);
  assert.doesNotMatch(log.join(''), /private apply cause|relay-address-marker|relay-header-marker/);
  assert.deepEqual(JSON.parse(await readFile(paths.config, 'utf8')), { mcpServers: { commit: entry } });
});

test('refuses a direct management operation while a restore marker is active', { timeout: 8000 }, async (t) => {
  const { paths, run } = await connect(t, 'url');
  await mkdir(paths.backups);
  await writeFile(paths.restoreInProgress, 'fixture');
  assert.deepEqual(await run({ action: 'add', name: 'restore', entry }), { status: 'refused', code: 'failed' });
  await assert.rejects(stat(paths.config), { code: 'ENOENT' });
});

test('direct management cannot read local values, reuse another MCP secret, or decrypt an old key', {
  timeout: 8000,
}, async (t) => {
  const { paths, run, encryptionKey, relayId } = await connect(t, 'url');
  const domain = 'http://127.0.0.1:1/scoped';
  const templated = { url: domain, type: 'http' as const, headers: { Authorization: `Bearer ${reference}` } };
  await writeFile(paths.env, 'EXAMPLE=local-marker\n');
  await writeFile(paths.config, JSON.stringify({ mcpServers: { manual: templated } }));
  const manual = configured(await run({ action: 'read', name: 'manual' }));
  assert.equal(manual.hidden, true);
  assert.deepEqual(
    await run({ action: 'replace', name: 'manual', expectedRevision: manual.revision, entry: templated }),
    { status: 'refused', code: 'secret_missing', secretNames: ['EXAMPLE'] },
  );
  assert.deepEqual(await run({ action: 'add', name: 'scoped', entry: templated }), {
    status: 'refused',
    code: 'secret_missing',
    secretNames: ['EXAMPLE'],
  });
  const own = await encryptMcpSecret(encryptionKey, {
    relayId,
    mcp: 'scoped',
    address: domain,
    name: 'EXAMPLE',
    value: 'scoped-marker',
  });
  const added = configured(await run({ action: 'add', name: 'scoped', entry: templated, secrets: [own] }));
  assert.deepEqual(added.secretNames, ['EXAMPLE']);
  assert.deepEqual(await run({ action: 'add', name: 'other', entry: templated, secrets: [own] }), {
    status: 'refused',
    code: 'secret_not_readable',
  });
  const restarted = await connect(t, 'url');
  assert.notDeepEqual(restarted.encryptionKey, encryptionKey);
  assert.deepEqual(await restarted.run({ action: 'add', name: 'scoped', entry: templated, secrets: [own] }), {
    status: 'refused',
    code: 'secret_not_readable',
  });
});

test('a running Relay keeps the ownership file stable after load, add, edit, and crash cleanup', {
  timeout: 10000,
}, async (t) => {
  const { paths, run, encryptionKey, relayId } = await connect(t, 'url');
  const initial = { ...entry, type: 'http' as const };
  const withSecret = { ...initial, headers: { Authorization: reference } };
  const secret = await encryptMcpSecret(encryptionKey, {
    relayId,
    mcp: 'secured',
    address: initial.url,
    name: 'EXAMPLE',
    value: 'inode-secret',
  });
  const old = { entry: { ...initial, url: 'http://127.0.0.1:1/previous' } };
  const provenance = { mcps: { plain: { entry: initial }, interrupted: { entry: initial, previous: old } } };
  await writeFile(paths.config, JSON.stringify({ mcpServers: { plain: initial, interrupted: initial } }));
  await writeProvenance(paths.hubMcps, provenance);
  const beforeCleanup = await fileVersion(paths.hubMcps);
  await delay(350);
  const clean = JSON.parse(await readFile(paths.hubMcps, 'utf8'));
  assert.deepEqual(clean, { mcps: { plain: { entry: initial }, interrupted: { entry: initial } } });
  const cleanVersion = await fileVersion(paths.hubMcps);
  assert.ok(cleanVersion);
  assert.notEqual(cleanVersion, beforeCleanup);
  await delay(350);
  assert.equal(await fileVersion(paths.hubMcps), cleanVersion, 'plain and cleaned records must not trigger rewrites');
  const added = configured(await run({ action: 'add', name: 'secured', entry: withSecret, secrets: [secret] }));
  const addedVersion = await fileVersion(paths.hubMcps);
  assert.notEqual(addedVersion, cleanVersion);
  await delay(350);
  assert.equal(await fileVersion(paths.hubMcps), addedVersion, 'adding secrets commits once');
  configured(await run({ action: 'replace', name: 'secured', expectedRevision: added.revision, entry: initial }));
  const editedVersion = await fileVersion(paths.hubMcps);
  assert.notEqual(editedVersion, addedVersion);
  await delay(350);
  assert.equal(await fileVersion(paths.hubMcps), editedVersion, 'removing secrets commits once');
  const edited = JSON.parse(await readFile(paths.hubMcps, 'utf8'));
  assert.deepEqual(edited.mcps.secured, { entry: initial });
});

test('an MCP from the Hub never gets local values when hub-mcps.json is missing or its entry was away', {
  timeout: 10000,
}, async (t) => {
  const { paths, run, encryptionKey, relayId, log } = await connect(t, 'url');
  const url = 'http://127.0.0.1:1/owned';
  const templated = { url, type: 'http' as const, headers: { Authorization: reference } };
  const secret = await encryptMcpSecret(encryptionKey, {
    relayId,
    mcp: 'owned',
    address: url,
    name: 'EXAMPLE',
    value: 'hub-value',
  });
  await writeFile(paths.env, 'EXAMPLE=local-marker\n');
  configured(await run({ action: 'add', name: 'owned', entry: templated, secrets: [secret] }));
  /** Returns what the Relay would use now, as after a restart. */
  const load = async () => {
    const provenance = await readProvenance(paths);
    const text = await readFile(paths.config, 'utf8');
    return parseMcpConfig(text, { EXAMPLE: 'local-marker' }, { provenance, configFile: null });
  };
  const withEntry = await readFile(paths.config, 'utf8');
  await writeFile(paths.config, '{"mcpServers":{}}');
  await delay(350);
  assert.deepEqual(JSON.parse(await readFile(paths.hubMcps, 'utf8')), { mcps: { owned: { entry: templated } } });
  await writeFile(paths.config, withEntry);
  const returned = await load();
  assert.deepEqual(returned.entries, []);
  assert.match(returned.errors[0]?.message ?? '', /Missing environment variable EXAMPLE/);

  await rm(paths.hubMcps);
  await assert.rejects(load(), /hub-mcps\.json is missing/);
  await delay(350);
  assert.match(log.join(''), /hub-mcps\.json is missing\. Restore it from a backup/);
  assert.deepEqual(await run({ action: 'add', name: 'other', entry }), { status: 'refused', code: 'failed' });
  await assert.rejects(stat(paths.hubMcps), { code: 'ENOENT' }, 'a new change must not hide the missing file');
  assert.doesNotMatch(log.join(''), /local-marker|hub-value/);
});

test('uninstalling an MCP deletes its record and secrets', { timeout: 8000 }, async (t) => {
  const { paths, run } = await connect(t, 'url');
  const { revision } = configured(await run({ action: 'add', name: 'gone', entry }));
  assert.equal((await run({ action: 'remove', name: 'gone', expectedRevision: revision })).status, 'done');
  assert.deepEqual(JSON.parse(await readFile(paths.hubMcps, 'utf8')), { mcps: {} });
});

test('a change that still waits when its connection ends is not made', { timeout: 8000 }, async (t) => {
  const { paths, frame, socket, log } = await connect(t, 'url');
  await mkdir(paths.backups);
  await writeFile(paths.restoreInProgress, 'fixture');
  await writeFile(paths.config, '{"mcpServers":{}}');
  // The load of mcp.json now waits for the restore, and the change waits for the load.
  await delay(250);
  sendMessage(socket, await frame({ action: 'add', name: 'late', entry }));
  await delay(100);
  socket.terminate();
  await rm(paths.restoreInProgress);
  await delay(600);
  assert.equal(await readFile(paths.config, 'utf8'), '{"mcpServers":{}}');
  assert.match(log.join(''), /hub_management_failed/);
});

test('logs one safe event with the secret name when the private key is unavailable', async (t) => {
  const { keys, paths, logger, log } = await disk(t);
  const pairing: Pairing = {
    relayId: 'relay',
    hubUrl: 'http://localhost',
    keyPair: keys,
    hubPublicKey: keys.publicKey,
    managementLevel: 'url',
  };
  await replacePrivateFile(paths.pairing, pairing);
  const { publicKey } = await createEncryptionKey();
  const secret = await encryptMcpSecret(publicKey, {
    relayId: 'relay',
    mcp: 'secured',
    address: entry.url,
    name: 'EXAMPLE',
    value: 'must-not-log-this-secret',
  });
  const manager = new ManagedMcps({
    paths,
    logger,
    env: {},
    restoreIsActive: async () => false,
    apply: () => undefined,
  });
  const result = await manager.run(
    pairing,
    {
      requestId: 'missing-key-request',
      hubPublicKey: keys.publicKey,
      operation: {
        action: 'add',
        name: 'secured',
        entry: { ...entry, headers: { Authorization: reference } },
        secrets: [secret],
      },
    },
    false,
  );
  assert.deepEqual(result, { status: 'refused', code: 'secret_not_readable' });
  const errors = log
    .map((line) => JSON.parse(line))
    .filter(({ event }) => event === 'mcp_management_secret_read_failed');
  assert.equal(errors.length, 1);
  const [{ requestId, mcp, secretName, reason }] = errors;
  assert.deepEqual(
    { requestId, mcp, secretName, reason },
    { requestId: 'missing-key-request', mcp: 'secured', secretName: 'EXAMPLE', reason: 'key_unavailable' },
  );
  assert.ok(!log.join('').includes(secret.encryptedValue));
  assert.doesNotMatch(log.join(''), /must-not-log-this-secret|The Relay encryption key is not available/);
});

for (const level of ['off', 'url', 'all'] as const) {
  test(`enforces ${level} for command operations without trusting the Hub`, { timeout: 8000 }, async (t) => {
    const { dir, paths, run } = await connect(t, level);
    const marker = join(dir, 'started-marker');
    const command = {
      command: process.execPath,
      args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "started");', marker],
      env: { SAMPLE: 'fixture' },
    };
    const actionAdd = await run({ action: 'add', name: 'cmd', entry: command });
    if (level !== 'all') {
      assert.deepEqual(actionAdd, { status: 'refused', code: 'not_allowed' });
      if (level === 'url') {
        const http = configured(await run({ action: 'add', name: 'url', entry }));
        assert.deepEqual(
          await run({ action: 'replace', name: 'url', expectedRevision: http.revision, entry: command }),
          { status: 'refused', code: 'not_allowed' },
        );
      }
      await assert.rejects(stat(marker), { code: 'ENOENT' });
      await writeFile(
        paths.config,
        JSON.stringify({ mcpServers: { cmd: { command: '/path/that/does-not-exist' }, damaged: { command: true } } }),
      );
      for (const name of ['cmd', 'damaged']) {
        assert.deepEqual(await run({ action: 'read', name }), { status: 'refused', code: 'not_allowed' });
        assert.deepEqual(await run({ action: 'replace', name, entry, expectedRevision: '0'.repeat(64) }), {
          status: 'refused',
          code: 'not_allowed',
        });
        assert.deepEqual(await run({ action: 'remove', name, expectedRevision: '0'.repeat(64) }), {
          status: 'refused',
          code: 'not_allowed',
        });
      }
      assert.deepEqual(await run({ action: 'add', name: 'cmd', entry: command }), {
        status: 'refused',
        code: level === 'off' ? 'not_allowed' : 'name_taken',
      });
      return;
    }
    const added = configured(actionAdd);
    assert.equal(added.transport, 'stdio');
    assert.deepEqual(added.entry, command);
    assert.deepEqual(added.envNames, ['SAMPLE']);
    assert.deepEqual(configured(await run({ action: 'read', name: 'cmd' })), added);
    const changed = configured(await run({ action: 'replace', name: 'cmd', expectedRevision: added.revision, entry }));
    assert.equal(changed.transport, 'http');
    const back = configured(
      await run({ action: 'replace', name: 'cmd', expectedRevision: changed.revision, entry: command }),
    );
    await saveManagementLevel(paths.pairing, 'url');
    assert.deepEqual(await run({ action: 'read', name: 'cmd' }), { status: 'refused', code: 'not_allowed' });
    assert.deepEqual(await run({ action: 'remove', name: 'cmd', expectedRevision: back.revision }), {
      status: 'refused',
      code: 'not_allowed',
    });
    await saveManagementLevel(paths.pairing, 'all');
    assert.deepEqual(await run({ action: 'remove', name: 'cmd', expectedRevision: back.revision }), {
      status: 'done',
      configuration: null,
    });
    await writeFile(paths.config, JSON.stringify({ mcpServers: { damaged: { url: entry.url, command: 'bad' } } }));
    const damaged = configured(await run({ action: 'read', name: 'damaged' }));
    assert.equal(damaged.transport, null);
    assert.deepEqual(damaged.envNames, []);
    assert.deepEqual(damaged.headerNames, []);
    assert.deepEqual(await run({ action: 'remove', name: 'damaged', expectedRevision: damaged.revision }), {
      status: 'done',
      configuration: null,
    });
  });
}
