import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import dns from 'node:dns';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo, LookupFunction } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, mock, type TestContext, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { CLOSE_CODES, type LauncherRequest, sendMessage } from '@mcp-platform/shared';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import pino from 'pino';
import { Agent, fetch as undiciFetch } from 'undici';
import { startDummyMcp } from '../../dummy-mcp/src/start-dummy-mcp.ts';
import { createHub } from '../../hub/src/hub.ts';
import { hubPaths } from '../../hub/src/paths.ts';
import { approveAddress, revokeAddress } from './approvals/address-approvals.ts';
import { issueRunnerToken, unpairRunner } from './host-runner/pairing-store.ts';
import { pairWithHub, readPairing, rotateRelayKey } from './pairing/pairing.ts';
import { Relay } from './relay.ts';
import { startFakeLauncher } from './testing/fake-launcher.ts';
import { startFakeRunner } from './testing/fake-runner.ts';

/** Connects every hostname to this computer, as the tunnel does it for the Hub. */
const dispatcher = new Agent({
  connect: { lookup: (_hostname, _options, done) => done(null, [{ address: '127.0.0.1', family: 4 }]) },
});
const localFetch = ((url: string, init: object) =>
  undiciFetch(url, { ...init, dispatcher })) as unknown as typeof fetch;

const lookup: LookupFunction = dns.lookup;
before(() => {
  mock.method(dns, 'lookup', (...[host, options, callback]: Parameters<LookupFunction>) => {
    const fixture = host === 'my-mcp' || host === 'host.docker.internal';
    lookup(fixture ? '127.0.0.1' : host, options, callback);
  });
  syncBuiltinESMExports();
});
after(async () => {
  mock.restoreAll();
  syncBuiltinESMExports();
  await dispatcher.destroy();
});

/** Keep the real local port while presenting a named endpoint to the Relay. */
function fixtureUrl(text: string, host = 'my-mcp'): string {
  const url = new URL(text);
  url.hostname = host;
  return url.href;
}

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
    runnerFile: join(dir, 'runner.json'),
    runnerPort: 0,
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
    pairingFile,
    approvalsFile,
    launches,
    events,
    online,
    tools,
    connectClient,
    writeConfig: (mcpServers: object) => writeFile(configFile, JSON.stringify({ mcpServers })),
    writeBroken: () => writeFile(configFile, '{'),
    pair: async () =>
      pairWithHub(pairingFile, hubUrl, (await owner('POST', `/api/v1/relays/${id}/pairing-tokens`)).token),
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
  await writeConfig({ dummy: { url: fixtureUrl(mcp.url) } });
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
  await writeConfig({ dummy: { url: fixtureUrl(first.url) } });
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
    dummy: { url: fixtureUrl(first.url) },
    other: { url: fixtureUrl(second.url) },
    wrong: { url: 'nothing' },
  });
  await waitFor(async () => (await online()).length === 2);
  assert.ok(events.some(({ event, mcp }) => event === 'mcp_config_invalid' && mcp === 'wrong'));
  await writeBroken();
  await waitFor(() => events.some(({ event }) => event === 'mcp_config_failed'));
  assert.deepEqual(await online(), ['dummy', 'other']);
  await writeConfig({ dummy: { url: fixtureUrl(first.url) } });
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
  await writeConfig({ dummy: { url: fixtureUrl(mcp.url) } });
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

test('watches the exact URL approval, reports offline MCPs, and ends open calls on revoke', async (t) => {
  const mcp = await startDummyMcp({ port: 0 });
  t.after(() => mcp.close());
  const { relay, approvalsFile, writeConfig, pair, tools, owner, events, connectClient } = await setup(t);
  const address = { host: 'host.docker.internal', port: Number(new URL(mcp.url).port) };
  const wrongPort = { ...address, port: 1 };
  await approveAddress(approvalsFile, 'other', address);
  await approveAddress(approvalsFile, 'dummy', { ...address, host: '10.0.0.1' });
  await writeConfig({
    dummy: { url: fixtureUrl(mcp.url, address.host) },
    host: { command: 'node', runtime: 'host' },
  });
  await pair();
  await relay.start();
  await waitFor(async () => (await tools()).length === 2);
  const offline = async () => (await tools()).map(({ name, status }) => [name, status]);
  assert.deepEqual((await offline()).sort(), [
    ['dummy', 'offline'],
    ['host', 'offline'],
  ]);
  for (const { id } of await tools()) {
    assert.deepEqual((await owner('GET', `/api/v1/mcps/${id}/tools`)).items, []);
  }
  const warnings = () => events.filter(({ event }) => event === 'mcp_approval_needed');
  const expectedAddress = `${address.host}:${address.port}`;
  assert.deepEqual(
    warnings().map(({ mcp: name, address }) => [name, address]),
    [['dummy', expectedAddress]],
  );
  await approveAddress(approvalsFile, 'dummy', wrongPort);
  await waitFor(() =>
    events.some(
      ({ event, mcp: name, addresses }) =>
        event === 'approvals_changed' &&
        name === 'dummy' &&
        addresses.some(({ port }: { port: number }) => port === wrongPort.port),
    ),
  );
  assert.equal(warnings().length, 1);
  assert.deepEqual((await offline()).sort(), [
    ['dummy', 'offline'],
    ['host', 'offline'],
  ]);

  await approveAddress(approvalsFile, 'dummy', address);
  const dummyStatus = async () => (await tools()).find(({ name }) => name === 'dummy')?.status;
  await waitFor(async () => (await dummyStatus()) === 'online');
  const client = await connectClient();
  try {
    const progress = Promise.withResolvers<void>();
    const ended = assert.rejects(
      client.callTool(
        { name: 'slow', arguments: { steps: 100, delayMs: 1_000 } },
        { onprogress: () => progress.resolve(), timeout: 12_000 },
      ),
      /connection is unavailable/i,
    );
    await Promise.race([progress.promise, ended.then(() => assert.fail('Call ended before revoke'))]);
    assert.equal(await revokeAddress(approvalsFile, 'dummy', address), true);
    await ended;
    await waitFor(() => mcp.wasCancelled());
    await waitFor(async () => (await dummyStatus()) === 'offline');
    assert.deepEqual(
      warnings().map(({ address }) => address),
      [expectedAddress, expectedAddress],
    );
    assert.equal(events.filter(({ event }) => event === 'mcp_config_loaded').length, 1);
  } finally {
    await client.close();
  }
});

test('does not follow redirects from an approved URL to a different explicit port', async (t) => {
  let targetHits = 0;
  let sourceHits = 0;
  const target = createServer((_request, response) => {
    targetHits += 1;
    response.writeHead(204).end();
  });
  const source = createServer((_request, response) => {
    sourceHits += 1;
    response.writeHead(307, { location: `http://localhost:${(target.address() as AddressInfo).port}/mcp` }).end();
  });
  for (const server of [target, source]) {
    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
    t.after(
      () =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        }),
    );
  }
  const { relay, approvalsFile, writeConfig, events } = await setup(t);
  const address = { host: 'host.docker.internal', port: (source.address() as AddressInfo).port };
  const url = `http://${address.host}:${address.port}/mcp`;
  await approveAddress(approvalsFile, 'stream', address);
  await approveAddress(approvalsFile, 'events', address);
  await writeConfig({ stream: { url }, events: { url, type: 'sse' } });
  await relay.start();
  const failure = (name: string) => events.find(({ event, mcp }) => event === 'mcp_connect_failed' && mcp === name);
  await waitFor(() => Boolean(failure('stream') && failure('events')));
  assert.ok(sourceHits >= 2);
  assert.equal(targetHits, 0);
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

test('watches a runner pairing file created after startup and closes the socket on unpair', {
  timeout: 6_000,
}, async (t) => {
  const { relay, pairingFile, events } = await setup(t);
  await relay.start();
  const port = events.find(({ event }) => event === 'runner_listening')?.port;
  assert.equal(typeof port, 'number');
  const file = join(dirname(pairingFile), 'runner.json');
  const { token } = await issueRunnerToken(file);
  const fake = await startFakeRunner(t, `http://127.0.0.1:${port}`, token);
  const socket = fake.connection.socket;
  assert.ok(socket);
  const closed = once(socket, 'close');
  await unpairRunner(file);
  assert.equal((await closed)[0], CLOSE_CODES.unpaired);
  fake.connection.close();
});
