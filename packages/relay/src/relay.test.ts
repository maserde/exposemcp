import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, type TestContext, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeBackup } from '@exposemcp/shared';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import pino from 'pino';
import { Agent, fetch as undiciFetch } from 'undici';
import { startDummyMcp } from '../../dummy-mcp/src/start-dummy-mcp.ts';
import { createHub } from '../../hub/src/hub.ts';
import { hubPaths } from '../../hub/src/paths.ts';
import { restoreRelay } from './cli/backup.ts';
import { pairWithHub, readPairing, rotateRelayKey } from './pairing/pairing.ts';
import { relayPaths } from './paths.ts';
import { Relay } from './relay.ts';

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

async function setup(t: TestContext) {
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
  const owner = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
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
  const online = async () => (await owner('GET', '/api/v1/relays')).items[0]?.status === 'online';
  const tools = async () =>
    (await owner('GET', '/api/v1/mcps')).items as { id: string; name: string; status: string }[];
  const connectClient = async () => {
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
  const online = async () =>
    (await tools())
      .filter(({ status }) => status === 'online')
      .map(({ name }) => name)
      .sort();
  const connections = () => events.filter(({ event, mcp }) => event === 'mcp_connected' && mcp === 'dummy').length;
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

test('changes the Relay key and the Hub key without pairing again', async (t) => {
  const { hub, relay, owner, writeConfig, pair, online, pairingFile, events } = await setup(t);
  await writeConfig({});
  const before = await pair();
  await relay.start();
  await waitFor(online);
  const connected = () => events.filter(({ event }) => event === 'relay_connected').length;
  await rotateRelayKey(pairingFile);
  await waitFor(async () => connected() === 2 && (await online()));
  const rotated = await readPairing(pairingFile);
  assert.notEqual(rotated?.keyPair.publicKey.x, before.keyPair.publicKey.x);
  assert.equal(rotated?.nextKeyPair, undefined);
  await owner('POST', '/api/v1/hub-key-changes');
  await waitFor(async () => connected() === 3 && (await online()));
  assert.notEqual((await readPairing(pairingFile))?.hubPublicKey.x, before.hubPublicKey.x);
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
  const online = async () => (await tools())[0]?.status === 'online';
  const token = async () => {
    const client = await connectClient();
    const { content } = await client.callTool({ name: 'env', arguments: { name: 'TOKEN' } });
    await client.close();
    return content;
  };
  await writeSecrets('MY_TOKEN=first-secret-value');
  await waitFor(online);
  assert.deepEqual(await token(), [{ type: 'text', text: 'first-secret-value' }]);
  const connections = () => events.filter(({ event }) => event === 'mcp_connected').length;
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
