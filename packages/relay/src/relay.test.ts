import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { type LauncherRequest, sendMessage } from '@mcp-platform/shared';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import pino from 'pino';
import { Agent, fetch as undiciFetch } from 'undici';
import { startDummyMcp } from '../../dummy-mcp/src/start-dummy-mcp.ts';
import { createHub } from '../../hub/src/hub.ts';
import { hubPaths } from '../../hub/src/paths.ts';
import { approveAddress } from './approvals/address-approvals.ts';
import { pairWithHub, readPairing, rotateRelayKey } from './pairing/pairing.ts';
import { Relay } from './relay.ts';
import { startFakeLauncher } from './testing/fake-launcher.ts';

/** Connects every hostname to this computer, as the tunnel does it for the Hub. */
const dispatcher = new Agent({
  connect: { lookup: (_hostname, _options, done) => done(null, [{ address: '127.0.0.1', family: 4 }]) },
});
const localFetch = ((url: string, init: object) =>
  undiciFetch(url, { ...init, dispatcher })) as unknown as typeof fetch;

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
  const [pairingFile, configFile] = [join(dir, 'relay.json'), join(dir, 'mcp.json')];
  const approvalsFile = join(dir, 'approvals.json');
  const launches: LauncherRequest[] = [];
  const launcherSocket = await startFakeLauncher(t, (request, socket) => {
    launches.push(request);
    if (request.type === 'keep') {
      sendMessage(socket, { type: 'done' });
      socket.close();
    }
  });
  const relay = new Relay({
    pairingFile,
    configFile,
    approvalsFile,
    launcherSocket,
    env: {},
    logger,
    pollIntervalMs: 50,
  });
  t.after(async () => {
    await relay.close();
    await hub.close();
    await rm(dir, { recursive: true });
  });
  const online = async () => (await owner('GET', '/api/v1/relays')).items[0]?.status === 'online';
  const tools = async () => (await owner('GET', '/api/v1/mcps')).items as { name: string; status: string }[];
  return {
    hub,
    hubUrl,
    relay,
    owner,
    id,
    pairingFile,
    approvalsFile,
    launches,
    events,
    online,
    tools,
    writeConfig: (mcpServers: object) => writeFile(configFile, JSON.stringify({ mcpServers })),
    writeBroken: () => writeFile(configFile, '{'),
    pair: async () =>
      pairWithHub(pairingFile, hubUrl, (await owner('POST', `/api/v1/relays/${id}/pairing-tokens`)).token),
    echo: async () => {
      const [mcp] = (await owner('GET', '/api/v1/mcps')).items;
      const hostname = 'mcp-dummy.example.com';
      await owner('PATCH', `/api/v1/mcps/${mcp.id}`, { exposed: true, hostname });
      const { key } = await owner('POST', '/api/v1/api-keys', {
        name: 'test',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        access: [{ mcpId: mcp.id }],
      });
      const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'auto' } });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`http://${hostname}:${new URL(hubUrl).port}/mcp`), {
          fetch: localFetch,
          requestInit: { headers: { authorization: `Bearer ${key}` } },
        }),
      );
      try {
        return (await client.callTool({ name: 'echo', arguments: { text: 'hé' } })).content;
      } finally {
        await client.close();
      }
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
  await writeConfig({ dummy: { url: first.url }, other: { url: second.url }, wrong: { url: 'nothing' } });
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
  const { hubUrl, owner, id, pairingFile } = await setup(t);
  const { token } = await owner('POST', `/api/v1/relays/${id}/pairing-tokens`);
  const cli = spawn(process.execPath, [new URL('./cli/main.ts', import.meta.url).pathname, 'pair', hubUrl, '--json'], {
    env: { ...process.env, DATA_DIR: dirname(pairingFile) },
  });
  let output = '';
  cli.stdout.on('data', (part) => (output += part));
  cli.stdin.end(`${token}\n`);
  const [code] = await once(cli, 'close');
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(output), { relayId: id, hubUrl });
  assert.equal((await readPairing(pairingFile))?.relayId, id);
});

test('restarts a container MCP after an approval, and tells the Launcher which caches to keep', async (t) => {
  const { relay, writeConfig, approvalsFile, launches, events } = await setup(t);
  await writeConfig({ grafana: { command: 'uvx', args: ['mcp-grafana@2.7.0'] }, wrong: { url: 'nothing' } });
  await relay.start();
  const starts = () => launches.flatMap((request) => (request.type === 'start' ? [request.launch.allow] : []));
  await waitFor(() => starts().length === 1 && launches.some(({ type }) => type === 'keep'));
  assert.deepEqual(
    launches.find(({ type }) => type === 'keep'),
    { type: 'keep', mcps: ['grafana', 'wrong'] },
    'an entry with an error keeps its cache',
  );
  const address = { host: 'host.docker.internal' as const, port: 3847 };
  await approveAddress(approvalsFile, 'grafana', address);
  await waitFor(() => starts().length === 2);
  assert.deepEqual(starts(), [[], [address]]);

  await writeFile(approvalsFile, '{');
  await waitFor(() => events.some(({ event }) => event === 'approvals_failed'));
  assert.equal(starts().length, 2, 'a broken file changes nothing');
});
