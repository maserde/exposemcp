import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import nodeFs, { type PathLike, type StatsListener, type StatWatcher } from 'node:fs';
import fs, { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, type TestContext, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { startDummyMcp } from '@exposemcp/dummy-mcp';
import type { Hub } from '@exposemcp/hub/hub.ts';
import { createHub } from '@exposemcp/hub/hub.ts';
import type { McpResponse } from '@exposemcp/hub/modules/mcps/mcp-schemas.ts';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { restoreRelay } from '@exposemcp/relay/cli/backup.ts';
import { HubConnection } from '@exposemcp/relay/hub-connection/hub-connection.ts';
import type { Pairing } from '@exposemcp/relay/pairing/pairing.ts';
import { pairWithHub, readPairing, rotateRelayKey, saveManagementLevel } from '@exposemcp/relay/pairing/pairing.ts';
import { mcpSummarySchema, relayMessageSchema, writeBackup } from '@exposemcp/shared';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import pino from 'pino';
import { Agent, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import { McpRegistry } from './mcp-registry.ts';
import { relayPaths } from './paths.ts';
import { Relay } from './relay.ts';

type FixtureOwner = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => Promise<any>;
type TestTool = Pick<McpResponse, 'id' | 'name'> & { status: string };
type EchoContent = CallToolResult['content'];
interface RelayFixture {
  hub: Hub;
  hubUrl: string;
  relay: Relay;
  owner: FixtureOwner;
  id: any;
  dataDir: string;
  pairingFile: string;
  events: Record<string, any>[];
  online: () => Promise<boolean>;
  tools: () => Promise<TestTool[]>;
  connectClient: () => Promise<Client>;
  writeConfig: (mcpServers: object) => Promise<void>;
  writeSecrets: (text: string) => Promise<void>;
  writeBroken: () => Promise<void>;
  pair: () => Promise<Pairing>;
  echo: () => Promise<EchoContent>;
}

/** Connects every hostname to this computer, as the tunnel does it for the Hub. */
const dispatcher = new Agent({
  connect: { lookup: (_hostname, _options, done) => done(null, [{ address: '127.0.0.1', family: 4 }]) },
});
const localFetch = ((url: string, init: object) =>
  undiciFetch(url, { ...init, dispatcher })) as unknown as typeof fetch;

after(() => dispatcher.destroy());

/** Wait for a file watcher or a Hub update without fixing the schedule. */
async function waitFor(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await condition()) {
      return;
    }
    await sleep(20);
  }
  throw new Error('The condition was not true within 8 seconds');
}

async function setup(t: TestContext): Promise<RelayFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'relay-'));
  const events: Record<string, any>[] = [];
  const logger = pino(
    { level: 'debug', serializers: { error: pino.stdSerializers.errWithCause } },
    { write: (line: string) => void events.push(JSON.parse(line)) },
  );
  const paths = hubPaths(dir);
  await mkdir(paths.logs);
  const hub = await createHub({ paths, logger });
  await hub.publicServer.listen({ port: 0, host: '127.0.0.1' });
  const hubUrl = `http://127.0.0.1:${(hub.publicServer.server.address() as AddressInfo).port}`;
  const owner = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object): Promise<any> => {
    const { body } = await hub.ownerServer.inject({ method, url, ...(payload && { payload }) });
    return body ? JSON.parse(body) : undefined;
  };
  const { id } = await owner('POST', '/api/v1/relays', { name: 'home' });
  const dataDir = join(dir, 'relay');
  await mkdir(dataDir);
  const files = relayPaths(dataDir);
  const relay = new Relay({ paths: files, env: {}, logger, pollIntervalMs: 50 });
  t.after(async () => {
    await relay.close();
    await hub.close();
    await rm(dir, { recursive: true });
  });
  const online = async (): Promise<boolean> => (await owner('GET', '/api/v1/relays')).items[0]?.status === 'online';
  const tools = async (): Promise<TestTool[]> =>
    (await owner('GET', '/api/v1/mcps')).items as { id: string; name: string; status: string }[];
  const connectClient = async (): Promise<Client> => {
    const mcp = (await tools()).find(({ name }) => name === 'dummy');
    assert.ok(mcp);
    const hostname = 'mcp-dummy.example.com';
    await owner('PATCH', `/api/v1/mcps/${mcp.id}`, { exposed: true, hostname });
    const { key } = await owner('POST', '/api/v1/api-keys', {
      name: 'test',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      access: [{ mcpId: mcp.id }],
    });
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    t.after(() => client.close());
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://${hostname}:${new URL(hubUrl).port}/mcp`), {
        fetch: localFetch,
        requestInit: { headers: { authorization: `Bearer ${key}` } },
      }),
    );
    return client;
  };
  return {
    hub,
    hubUrl,
    relay,
    owner,
    id,
    dataDir,
    pairingFile: files.pairing,
    events,
    online,
    tools,
    connectClient,
    writeConfig: (mcpServers: object) => writeFile(files.config, JSON.stringify({ mcpServers })),
    writeSecrets: (text: string) => writeFile(files.env, text),
    writeBroken: () => writeFile(files.config, '{'),
    pair: async () =>
      pairWithHub(files.pairing, hubUrl, (await owner('POST', `/api/v1/relays/${id}/pairing-tokens`)).token),
    echo: async () => {
      const client = await connectClient();
      return (await client.callTool({ name: 'echo', arguments: { text: 'hé' } })).content;
    },
  };
}

test('waits for pairing, and then a client can call an MCP through the Hub and the Relay', async (t) => {
  const mcp = await startDummyMcp({ port: 0 });
  t.after(() => mcp.close());
  const { relay, events, writeConfig, pair, online, tools, echo } = await setup(t);
  await writeConfig({ dummy: { url: mcp.url } });
  await relay.start();
  assert.ok(events.some(({ event }) => event === 'waiting_for_pairing'));
  await pair();
  await waitFor(online);
  await waitFor(async () => (await tools())[0]?.status === 'online');
  assert.deepEqual(await echo(), [{ type: 'text', text: 'hé' }]);
  const requestId = events.findLast(({ event }) => event === 'tool_call_finished')?.requestId;
  assert.deepEqual(
    events.filter((entry) => entry.requestId === requestId).map(({ event }) => event),
    ['tool_call_started', 'tool_call_started', 'tool_call_finished', 'tool_call_finished'],
    'the Hub and the Relay log the same requestId',
  );
});

test('follows changes of mcp.json, and a broken file changes nothing', async (t) => {
  const [first, second] = [await startDummyMcp({ port: 0 }), await startDummyMcp({ port: 0 })];
  t.after(() => Promise.all([first.close(), second.close()]));
  const { relay, events, writeConfig, writeBroken, pair, tools } = await setup(t);
  await writeConfig({ dummy: { url: first.url } });
  await pair();
  await relay.start();
  const online = async (): Promise<string[]> =>
    (await tools())
      .filter(({ status }) => status === 'online')
      .map(({ name }) => name)
      .sort();
  const connections = (): number =>
    events.filter(({ event, mcp }) => event === 'mcp_connected' && mcp === 'dummy').length;
  await waitFor(async () => (await online()).length === 1);
  await writeConfig({
    dummy: { url: first.url },
    other: { url: second.url },
    wrong: { url: 'nothing' },
  });
  await waitFor(async () => (await online()).length === 2);
  assert.ok(events.some(({ event, mcp }) => event === 'mcp_config_invalid' && mcp === 'wrong'));
  await writeBroken();
  await waitFor(() => events.some(({ event }) => event === 'mcp_config_failed'));
  assert.deepEqual(await online(), ['dummy', 'other']);
  await writeConfig({ dummy: { url: first.url } });
  await waitFor(async () => (await online()).length === 1);
  assert.equal(connections(), 1, 'an MCP that did not change keeps its connection');
});

test('applies a changed management level on the same connection', async (t) => {
  const { relay, pair, pairingFile, owner, id, events } = await setup(t);
  await pair();
  await relay.start();
  const url = `/api/v1/relays/${id}`;
  await waitFor(async () => (await owner('GET', url)).managementLevel === 'off');
  await saveManagementLevel(pairingFile, 'url');
  await waitFor(async () => (await owner('GET', url)).managementLevel === 'url');
  assert.deepEqual(
    events.filter(({ event }) => event === 'relay_connected').map(({ managementLevel }) => managementLevel),
    ['off'],
  );
  assert.deepEqual(
    events.filter(({ event }) => event === 'management_level_changed').map(({ managementLevel }) => managementLevel),
    ['url'],
  );
});

test('a new Relay works with a Hub that ignores the management level', async (t) => {
  const { relay, pair, pairingFile, online, owner, id, events, tools, echo, writeConfig } = await setup(t);
  const mcp = await startDummyMcp({ port: 0 });
  t.after(() => mcp.close());
  const legacyMcps = z.object({ type: z.literal('mcps'), mcps: z.array(mcpSummarySchema) });
  const parse = relayMessageSchema.parse.bind(relayMessageSchema);
  const reported: unknown[] = [];
  t.mock.method(relayMessageSchema, 'parse', (message: unknown) => {
    if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'mcps') {
      if ('managementLevel' in message) {
        reported.push(message.managementLevel);
      }
      return legacyMcps.parse(message);
    }
    return parse(message);
  });
  await writeConfig({ dummy: { url: mcp.url } });
  await pair();
  await relay.start();
  await waitFor(online);
  await saveManagementLevel(pairingFile, 'all');
  await waitFor(() => reported.includes('all'));
  await waitFor(async () => (await tools())[0]?.status === 'online');
  assert.equal((await owner('GET', `/api/v1/relays/${id}`)).managementLevel, null);
  assert.deepEqual(await echo(), [{ type: 'text', text: 'hé' }]);
  assert.equal(events.filter(({ event }) => event === 'relay_connected').length, 1);
});

test('a legacy pairing defaults to off and pairing again resets the level', async (t) => {
  const { pair, pairingFile } = await setup(t);
  const { managementLevel, ...legacy } = await pair();
  assert.equal(managementLevel, 'off');
  await writeFile(pairingFile, JSON.stringify(legacy));
  assert.equal((await readPairing(pairingFile))?.managementLevel, 'off');
  await saveManagementLevel(pairingFile, 'all');
  assert.equal((await readPairing(pairingFile))?.managementLevel, 'all');
  assert.equal((await pair()).managementLevel, 'off');
  assert.equal(JSON.parse(await fs.readFile(pairingFile, 'utf8')).managementLevel, 'off');
});

test('keeps the management level changed while a Relay key change is in flight', async (t) => {
  const { pair, pairingFile } = await setup(t);
  const before = await pair();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (init?.method === 'PUT') {
      entered.resolve();
      await release.promise;
    }
    return fetch(input, init);
  });
  const rotation = rotateRelayKey(pairingFile);
  try {
    await Promise.race([entered.promise, rotation]);
    await saveManagementLevel(pairingFile, 'all');
  } finally {
    release.resolve();
    await rotation;
  }
  const saved = await readPairing(pairingFile);
  assert.equal(saved?.managementLevel, 'all');
  assert.notEqual(saved?.keyPair.publicKey.x, before.keyPair.publicKey.x);
  assert.equal(saved?.nextKeyPair, undefined);
});

test('changes the Relay key and the Hub key without pairing again', async (t) => {
  const { hub, relay, owner, writeConfig, pair, online, pairingFile, events } = await setup(t);
  await writeConfig({});
  const before = await pair();
  await saveManagementLevel(pairingFile, 'url');
  await relay.start();
  await waitFor(online);
  const connected = (): number => events.filter(({ event }) => event === 'relay_connected').length;
  await rotateRelayKey(pairingFile);
  await waitFor(async () => connected() === 2 && (await online()));
  const rotated = await readPairing(pairingFile);
  assert.notEqual(rotated?.keyPair.publicKey.x, before.keyPair.publicKey.x);
  assert.equal(rotated?.nextKeyPair, undefined);
  assert.equal(rotated?.managementLevel, 'url');
  await owner('POST', '/api/v1/hub-key-changes');
  await waitFor(async () => connected() === 3 && (await online()));
  const afterHubRotation = await readPairing(pairingFile);
  assert.notEqual(afterHubRotation?.hubPublicKey.x, before.hubPublicKey.x);
  assert.equal(afterHubRotation?.managementLevel, 'url');
  assert.ok(hub);
});

test('a key change that was interrupted after the Hub accepted it can be repeated', async (t) => {
  const { pair, pairingFile } = await setup(t);
  const before = await pair();
  await rotateRelayKey(pairingFile);
  const after = (await readPairing(pairingFile))!;
  await writeFile(pairingFile, JSON.stringify({ ...before, nextKeyPair: after.keyPair }));
  await rotateRelayKey(pairingFile);
  assert.deepEqual(await readPairing(pairingFile), after);
});

test('explains why pairing failed, and changes nothing', async (t) => {
  const { hubUrl, pairingFile } = await setup(t);
  await assert.rejects(
    pairWithHub(pairingFile, hubUrl, 'pair_wrong'),
    /unknown, expired or already used.*pairing_token_invalid/,
  );
  await assert.rejects(pairWithHub(pairingFile, 'http://hub.example.com', 'x'), /must start with https/);
  await assert.rejects(pairWithHub(pairingFile, 'http://127.0.0.1:1', 'x'), /Could not reach the Hub/);
  assert.equal(await readPairing(pairingFile), null);
});

test('waits for mcp.json when it is missing', async (t) => {
  const { relay, events, writeConfig, pair, tools } = await setup(t);
  const mcp = await startDummyMcp({ port: 0 });
  t.after(() => mcp.close());
  await pair();
  await relay.start();
  assert.ok(events.some(({ event }) => event === 'mcp_config_missing'));
  await writeConfig({ dummy: { url: mcp.url } });
  await waitFor(async () => (await tools())[0]?.status === 'online');
});

test('the command line reads the pairing token from stdin', async (t) => {
  const { hubUrl, owner, id, dataDir, pairingFile } = await setup(t);
  const { token } = await owner('POST', `/api/v1/relays/${id}/pairing-tokens`);
  const cli = spawn(
    process.execPath,
    [new URL('./cli/main.ts', import.meta.url).pathname, 'pair', hubUrl, '--accept-risks', '--json'],
    {
      env: { ...process.env, DATA_DIR: dataDir },
    },
  );
  let output = '';
  cli.stdout.on('data', (part) => (output += part));
  cli.stdin.end(`${token}\n`);
  const [code] = await once(cli, 'close');
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(output), { relayId: id, hubUrl });
  assert.equal((await readPairing(pairingFile))?.relayId, id);
});

test('starts a command MCP with a secret from .env, and restarts it when the secret changes', async (t) => {
  const { relay, events, writeConfig, writeSecrets, pair, tools, connectClient } = await setup(t);
  const server = new URL('./testing/stdio-mcp.ts', import.meta.url).pathname;
  await writeConfig({ dummy: { command: process.execPath, args: [server], env: { TOKEN: '${MY_TOKEN}' } } });
  await pair();
  await relay.start();
  assert.ok(events.some(({ event, msg }) => event === 'mcp_config_invalid' && /MY_TOKEN/.test(msg)));
  const online = async (): Promise<boolean> => (await tools())[0]?.status === 'online';
  const token = async (): Promise<EchoContent> => {
    const client = await connectClient();
    const { content } = await client.callTool({ name: 'env', arguments: { name: 'TOKEN' } });
    await client.close();
    return content;
  };
  await writeSecrets('MY_TOKEN=first-secret-value');
  await waitFor(online);
  assert.deepEqual(await token(), [{ type: 'text', text: 'first-secret-value' }]);
  const connections = (): number => events.filter(({ event }) => event === 'mcp_connected').length;
  await writeSecrets('MY_TOKEN=second-secret-value');
  await waitFor(async () => connections() === 2 && (await online()));
  assert.doesNotMatch(JSON.stringify(events), /(first|second)-secret-value/);
});

test('a running Relay applies a restore that intentionally omits its config and pairing', async (t) => {
  const mcp = await startDummyMcp({ port: 0 });
  t.after(() => mcp.close());
  const { relay, writeConfig, pair, online, tools, dataDir } = await setup(t);
  await writeConfig({ dummy: { url: mcp.url } });
  await pair();
  await relay.start();
  await waitFor(async () => (await online()) && (await tools())[0]?.status === 'online');
  const file = join(dataDir, 'relay-backup.age');
  const password = 'test restore notification password';
  await writeBackup(file, 'relay', { '.env': Buffer.from('# test fixture').toString('base64') }, password);
  const { saved } = await restoreRelay(relayPaths(dataDir), file, true, async () => password);
  assert.ok(saved);
  await waitFor(async () => !(await online()));
  assert.equal(await readPairing(relayPaths(dataDir).pairing), null);
});

const restorePassword = 'isolated restore test password';

/** Stages an archive with a distinct MCP name so a transient application is observable. */
async function restoreFixture(dataDir: string, url: string, pairing?: string): Promise<string> {
  const file = join(dataDir, 'restore-fixture.age');
  await writeBackup(
    file,
    'relay',
    {
      'mcp.json': Buffer.from(JSON.stringify({ mcpServers: { restored: { url } } })).toString('base64'),
      ...(pairing !== undefined && { 'relay.json': pairing }),
    },
    restorePassword,
  );
  return file;
}

test('a live restore applies a different management level without reconnecting', async (t) => {
  const { relay, pair, owner, id, dataDir, events } = await setup(t);
  const pairing = await pair();
  await saveManagementLevel(relayPaths(dataDir).pairing, 'all');
  await relay.start();
  const url = `/api/v1/relays/${id}`;
  await waitFor(async () => (await owner('GET', url)).managementLevel === 'all');
  const archive = join(dataDir, 'management-restore.age');
  const restored = Buffer.from(JSON.stringify({ ...pairing, managementLevel: 'url' })).toString('base64');
  await writeBackup(archive, 'relay', { 'relay.json': restored }, restorePassword);
  await restoreRelay(relayPaths(dataDir), archive, true, async () => restorePassword);
  await waitFor(async () => (await owner('GET', url)).managementLevel === 'url');
  assert.equal(events.filter(({ event }) => event === 'relay_connected').length, 1);
});

test('a live Relay waits for the restore, then applies the new config once', { timeout: 12_000 }, async (t) => {
  const mcp = await startDummyMcp({ port: 0 });
  t.after(() => mcp.close());
  const { relay, writeConfig, pair, online, tools, dataDir } = await setup(t);
  const paths = relayPaths(dataDir);
  await writeConfig({ dummy: { url: mcp.url } });
  await pair();
  await relay.start();
  await waitFor(async () => (await online()) && (await tools())[0]?.status === 'online');
  const originalRead = fs.readFile;
  const archive = await restoreFixture(dataDir, mcp.url, (await originalRead(paths.pairing)).toString('base64'));
  const apply = t.mock.method(McpRegistry.prototype, 'apply');
  const connect = t.mock.method(HubConnection.prototype, 'start');
  const midMove = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const firstProbe = Promise.withResolvers<'marker' | 'data'>();
  const move = fs.rename;
  const inspect = fs.stat;
  const rename = t.mock.method(fs, 'rename', async (...args: Parameters<typeof move>): Promise<void> => {
    await move(...args);
    if (args[0] === paths.config) {
      midMove.resolve();
      await finish.promise;
    }
  });
  const stat = t.mock.method(fs, 'stat', (...args: Parameters<typeof inspect>): ReturnType<typeof inspect> => {
    const result = inspect(...args);
    if (args[0] === join(paths.backups, '.restore-in-progress')) {
      void result.then(
        () => firstProbe.resolve('marker'),
        () => {},
      );
    }
    return result;
  });
  // The restore itself reads the pairing once, before it starts to move files.
  let restoreHasRead = false;
  const read = t.mock.method(
    fs,
    'readFile',
    (...args: Parameters<typeof originalRead>): ReturnType<typeof originalRead> => {
      if (args[0] === paths.pairing && !restoreHasRead) {
        restoreHasRead = true;
      } else if (args[0] === paths.config || args[0] === paths.pairing) {
        firstProbe.resolve('data');
      }
      return originalRead(...args);
    },
  );
  syncBuiltinESMExports();
  const restoring = restoreRelay(paths, archive, true, async () => restorePassword);
  try {
    await midMove.promise;
    assert.equal(await firstProbe.promise, 'marker');
    assert.equal(apply.mock.callCount(), 0);
    assert.equal(connect.mock.callCount(), 0);
    assert.equal(await online(), true);
  } finally {
    finish.resolve();
    try {
      await restoring;
    } finally {
      rename.mock.restore();
      stat.mock.restore();
      read.mock.restore();
      syncBuiltinESMExports();
    }
  }
  await waitFor(async () => (await tools()).some(({ name, status }) => name === 'restored' && status === 'online'));
  assert.equal(apply.mock.callCount(), 1);
  assert.equal(connect.mock.callCount(), 0, 'restoring the same pairing does not reconnect');
});

test('a load spanning a complete failed restore discards the transient files', { timeout: 12_000 }, async (t) => {
  const mcp = await startDummyMcp({ port: 0 });
  t.after(() => mcp.close());
  const { relay, writeConfig, pair, online, dataDir, tools } = await setup(t);
  const paths = relayPaths(dataDir);
  await writeConfig({ dummy: { url: mcp.url } });
  await pair();
  await relay.start();
  await waitFor(async () => (await online()) && (await tools())[0]?.status === 'online');
  const archive = await restoreFixture(dataDir, mcp.url);
  const readEntered = Promise.withResolvers<void>();
  const readDuring = Promise.withResolvers<void>();
  const captured = Promise.withResolvers<void>();
  const returnRead = Promise.withResolvers<void>();
  const deciding = Promise.withResolvers<'reread' | 'applied'>();
  const move = fs.rename;
  const originalRead = fs.readFile;
  const applyOriginal = McpRegistry.prototype.apply;
  const apply = t.mock.method(
    McpRegistry.prototype,
    'apply',
    function (this: McpRegistry, ...args: Parameters<typeof applyOriginal>): void {
      deciding.resolve('applied');
      applyOriginal.apply(this, args);
    },
  );
  const connect = t.mock.method(HubConnection.prototype, 'start');
  const rename = t.mock.method(fs, 'rename', async (...args: Parameters<typeof move>): Promise<void> => {
    if (args[1] === paths.restoreMarker) {
      readDuring.resolve();
      await captured.promise;
      throw new Error('fixture restore notification failed');
    }
    await move(...args);
  });
  let reads = 0;
  const read = t.mock.method(
    fs,
    'readFile',
    async (...args: Parameters<typeof originalRead>): ReturnType<typeof originalRead> => {
      if (args[0] !== paths.config) {
        return originalRead(...args);
      }
      if (++reads > 1) {
        deciding.resolve('reread');
        return originalRead(...args);
      }
      readEntered.resolve();
      await readDuring.promise;
      try {
        return await originalRead(...args);
      } finally {
        captured.resolve();
        await returnRead.promise;
      }
    },
  );
  syncBuiltinESMExports();
  try {
    // A normal watcher load starts before any restore marker exists.
    await utimes(paths.config, 1, 1);
    await readEntered.promise;
    await assert.rejects(
      restoreRelay(paths, archive, true, async () => restorePassword),
      { message: 'fixture restore notification failed' },
    );
    returnRead.resolve();
    assert.equal(await deciding.promise, 'reread');
    assert.equal(apply.mock.callCount(), 0);
    assert.equal(connect.mock.callCount(), 0);
    assert.equal(await online(), true);
  } finally {
    readDuring.resolve();
    returnRead.resolve();
    rename.mock.restore();
    read.mock.restore();
    syncBuiltinESMExports();
  }
});

test('startup waits for a live marker and warns once if the restore was interrupted', {
  timeout: 12_000,
}, async (t) => {
  const { relay, writeConfig, events, dataDir } = await setup(t);
  const paths = relayPaths(dataDir);
  const marker = join(paths.backups, '.restore-in-progress');
  await mkdir(paths.backups);
  await writeFile(marker, 'interrupted-fixture');
  await writeConfig({});
  const observed = Promise.withResolvers<'marker' | 'data'>();
  const inspect = fs.stat;
  const originalRead = fs.readFile;
  const stat = t.mock.method(fs, 'stat', (...args: Parameters<typeof inspect>): ReturnType<typeof inspect> => {
    const result = inspect(...args);
    if (args[0] === marker) {
      void result.then(
        () => observed.resolve('marker'),
        () => {},
      );
    }
    return result;
  });
  const read = t.mock.method(
    fs,
    'readFile',
    (...args: Parameters<typeof originalRead>): ReturnType<typeof originalRead> => {
      if (args[0] === paths.config) {
        observed.resolve('data');
      }
      return originalRead(...args);
    },
  );
  syncBuiltinESMExports();
  const starting = relay.start();
  try {
    assert.equal(await observed.promise, 'marker');
    assert.ok(!events.some(({ event }) => event === 'mcp_config_loaded'));
    await utimes(marker, 1, 1);
    await starting;
    assert.equal(events.filter(({ event }) => event === 'relay_restore_timed_out').length, 1);
    assert.ok(events.some(({ event }) => event === 'mcp_config_loaded'));
    assert.equal(await originalRead(marker, 'utf8'), 'interrupted-fixture');
  } finally {
    await starting;
    stat.mock.restore();
    read.mock.restore();
    syncBuiltinESMExports();
  }
});

test('repairing an unreadable or missing config with identical bytes logs and applies it again', async (t) => {
  const { relay, events, dataDir, writeConfig, writeBroken } = await setup(t);
  const { config } = relayPaths(dataDir);
  const apply = t.mock.method(McpRegistry.prototype, 'apply');
  const count = (event: string): number => events.filter((entry) => entry.event === event).length;
  await writeConfig({});
  const originalStats = await fs.stat(config);
  let notify: (() => void) | undefined;
  const watchFile = nodeFs.watchFile;
  const watch = t.mock.method(
    nodeFs,
    'watchFile',
    (file: PathLike, options: { interval: number }, listener: StatsListener): StatWatcher => {
      if (file === config) {
        notify = (): void => listener(originalStats, originalStats);
        return watchFile(file, options, () => {});
      }
      return watchFile(file, options, listener);
    },
  );
  syncBuiltinESMExports();
  try {
    await relay.start();
  } finally {
    watch.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(notify);
  assert.equal(count('mcp_config_loaded'), 1);
  assert.equal(apply.mock.callCount(), 1);

  await writeBroken();
  notify();
  await waitFor(() => count('mcp_config_failed') > 0);
  assert.equal(apply.mock.callCount(), 1);
  await writeConfig({});
  notify();
  await waitFor(() => count('mcp_config_loaded') === 2);
  assert.equal(apply.mock.callCount(), 2);

  await rm(config);
  notify();
  await waitFor(() => count('mcp_config_missing') > 0);
  assert.equal(apply.mock.callCount(), 2);
  await writeConfig({});
  notify();
  await waitFor(() => count('mcp_config_loaded') === 3);
  assert.equal(apply.mock.callCount(), 3);
});

test('a stale restore marker error gives its absolute path and the recovery steps', async (t) => {
  const { dataDir } = await setup(t);
  const paths = relayPaths(dataDir);
  const archive = await restoreFixture(dataDir, 'https://mcp.example.com');
  await mkdir(paths.backups);
  await writeFile(paths.restoreInProgress, 'interrupted-fixture');
  await assert.rejects(
    restoreRelay(paths, archive, true, async () => restorePassword),
    {
      message: `A Relay restore marker already exists at "${paths.restoreInProgress}". Check that no restore is running, delete this file, and run the restore again.`,
    },
  );
});
