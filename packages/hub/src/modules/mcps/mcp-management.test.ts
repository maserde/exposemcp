import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { promisify } from 'node:util';
import { mcpCommands } from '@exposemcp/hub/cli/mcp-commands.ts';
import { OwnerApi } from '@exposemcp/hub/cli/owner-api.ts';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import { pairWithHub, saveManagementLevel } from '@exposemcp/relay/pairing/pairing.ts';
import { relayPaths } from '@exposemcp/relay/paths.ts';
import { Relay } from '@exposemcp/relay/relay.ts';
import { encryptMcpSecret, type ManagedRefusalCode, type ManagedResult } from '@exposemcp/shared';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, isJSONRPCRequest, Server } from '@modelcontextprotocol/server';
import pino from 'pino';

const runFile = promisify(execFile);
const collection = '/api/v1/mcps';
const headerMarker = 'managed-header-marker-199';
const invalidMarker = 'invalid-managed-marker-244';

/** Serves both MCP URL transports with recognizable responses on an ephemeral loopback port. */
async function startTargets(t: TestContext, observe?: (request: import('node:http').IncomingMessage) => void) {
  const tools = [{ name: 'echo', inputSchema: { type: 'object' as const } }];
  const http = createMcpHandler(() => {
    const mcp = new Server({ name: 'managed-http', version: '1' }, { capabilities: { tools: {} } });
    mcp.setRequestHandler('tools/list', () => ({ tools }));
    mcp.setRequestHandler('tools/call', () => ({ content: [{ type: 'text', text: 'http-target' }] }));
    return mcp;
  });
  const handleHttp = toNodeHandler(http);
  let stream: import('node:http').ServerResponse | undefined;
  const server = createServer(async (request, response) => {
    observe?.(request);
    if (request.url?.startsWith('/http-marker')) {
      await handleHttp(request, response);
      return;
    }
    if (request.method === 'GET' && request.url?.startsWith('/sse-marker')) {
      stream = response;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('event: endpoint\ndata: /messages\n\n');
      return;
    }
    if (request.method !== 'POST' || request.url !== '/messages' || !stream) {
      response.writeHead(404).end();
      return;
    }
    let body = '';
    for await (const chunk of request) {
      body += chunk;
    }
    const message: unknown = JSON.parse(body);
    response.writeHead(202).end();
    if (!isJSONRPCRequest(message)) {
      return;
    }
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'managed-sse', version: '1' },
          }
        : message.method === 'tools/list'
          ? { tools }
          : message.method === 'tools/call'
            ? { content: [{ type: 'text', text: 'sse-target' }] }
            : {};
    stream?.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n\n`);
  });
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  t.after(async () => {
    await http.close();
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const base = `http://127.0.0.1:${address.port}`;
  return { http: `${base}/http-marker`, sse: `${base}/sse-marker` };
}

/** Starts a real isolated Relay paired to a real test Hub. */
async function setup(t: TestContext, level: 'url' | 'all' = 'url') {
  const hub = await startTestHub(t);
  const dir = await mkdtemp(join(tmpdir(), 'hub-managed-relay-'));
  const paths = relayPaths(dir);
  const {
    body: { id },
  } = await hub.owner('POST', '/api/v1/relays', { body: { name: 'managed' } });
  const {
    body: { token },
  } = await hub.owner('POST', `/api/v1/relays/${id}/pairing-tokens`);
  await pairWithHub(paths.pairing, hub.url, token);
  await saveManagementLevel(paths.pairing, level);
  const relayLogs: string[] = [];
  const relay = new Relay({
    paths,
    env: {},
    logger: pino({ level: 'debug' }, { write: (line: string) => relayLogs.push(line) }),
    pollIntervalMs: 35,
  });
  t.after(async () => {
    await relay.close();
    await rm(dir, { recursive: true, force: true });
  });
  await relay.start();
  await waitFor(async () => (await hub.owner('GET', `/api/v1/relays/${id}`)).body.managementLevel === level);
  return { ...hub, relayId: id as string, relayPaths: paths, relayLogs };
}

/** Builds a cookie header from a test browser login. */
function cookieFrom(cookies: { name: string; value: string }[]): string {
  return cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ');
}

for (const initial of ['http', 'sse'] as const) {
  test(`manages ${initial}, changes transports in both directions, and calls a real tool`, {
    timeout: 15000,
  }, async (t) => {
    const targets = await startTargets(t);
    const hub = await setup(t);
    const { owner, relayId } = hub;
    const configuration = { url: targets[initial], type: initial, headers: { 'X-Example': headerMarker } };
    const created = await owner('POST', collection, { body: { relayId, name: 'managed', configuration } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.exposed, false);
    const record = `${collection}/${created.body.id}`;
    assert.equal(created.headers.location, record);
    const configPath = `${record}/configuration`;
    assert.deepEqual(
      (await owner('POST', collection, { body: { relayId, name: 'managed', configuration } })).body.code,
      'mcp_name_taken',
    );
    assert.deepEqual(
      (
        await owner('POST', collection, {
          body: {
            relayId,
            name: 'rejected',
            configuration: { ...configuration, headers: { authorization: invalidMarker } },
          },
        })
      ).body.code,
      'validation_failed',
    );
    const bad = await owner('POST', collection, {
      body: { relayId, name: 'rejected', configuration: { ...configuration, url: invalidMarker } },
    });
    assert.equal(bad.status, 422);
    assert.doesNotMatch(JSON.stringify(bad.body), /invalid-managed-marker-244/);
    const hostname = 'mcp-managed.example.com';
    const call = async (expected: string) => {
      await waitFor(async () => (await owner('GET', record)).body.status === 'online');
      const shown = await owner('PATCH', record, { body: { exposed: true, hostname } });
      assert.equal(shown.status, 200, JSON.stringify(shown.body));
      const { body: key } = await owner('POST', '/api/v1/api-keys', {
        body: {
          name: expected,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          access: [{ mcpId: created.body.id, includeFutureTools: true }],
        },
      });
      assert.ok(key.key, JSON.stringify(key));
      const called = await hub.mcp(hostname, key.key, 'tools/call', { name: 'echo', arguments: {} });
      assert.equal(called.body.result?.content?.[0]?.text, expected, JSON.stringify(called.body));
    };
    await call(`${initial}-target`);
    const before = await owner('GET', configPath);
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.deepEqual(before.body.configuration, configuration);
    assert.equal(before.body.hidden, false);
    const headersOnly = await owner('PUT', configPath, {
      body: {
        configuration: { ...configuration, headers: { 'X-Example': 'new-value' } },
        expectedRevision: before.body.revision,
      },
    });
    assert.equal(headersOnly.status, 200, JSON.stringify(headersOnly.body));
    assert.equal((await owner('GET', record)).body.exposed, true);
    const stale = await owner('PUT', configPath, { body: { configuration, expectedRevision: before.body.revision } });
    assert.equal(stale.body.code, 'resource_changed');
    const other = initial === 'http' ? 'sse' : 'http';
    const changed = await owner('PUT', configPath, {
      body: { configuration: { url: targets[other], type: other }, expectedRevision: headersOnly.body.revision },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await owner('GET', record)).body.exposed, false);
    await call(`${other}-target`);
    const changedBack = await owner('PUT', configPath, {
      body: { configuration, expectedRevision: changed.body.revision },
    });
    assert.equal(changedBack.body.transport, initial);
    const inUse = await owner('DELETE', record);
    assert.equal(inUse.body.code, 'mcp_in_use');
    assert.match(inUse.body.detail, /hub mcps uninstall/);
    const uninstalled = await owner('DELETE', `${configPath}?expectedRevision=${changedBack.body.revision}`);
    assert.equal(uninstalled.status, 204, JSON.stringify(uninstalled.body));
    assert.equal((await owner('GET', configPath)).body.code, 'mcp_not_found');
    assert.equal((await owner('GET', record)).body.exposed, false);
    const spec = await owner('GET', '/api/v1/openapi.json');
    assert.ok(spec.body.paths[collection].post);
    assert.deepEqual(Object.keys(spec.body.paths[`${collection}/{mcpId}/configuration`]).sort(), [
      'delete',
      'get',
      'put',
    ]);
    await waitFor(async () => (await readdir(hub.paths.logs)).some((name) => name.includes('audit')));
    const logFiles = await readdir(hub.paths.logs);
    const audit = (await Promise.all(logFiles.map((name) => readFile(join(hub.paths.logs, name), 'utf8')))).join('');
    assert.match(audit, new RegExp(relayId));
    assert.match(audit, /configuration/);
    const database = (await readFile(hub.paths.database)).toString();
    assert.doesNotMatch(
      [audit, database, JSON.stringify(hub.events), ...hub.relayLogs].join(''),
      /http-marker|sse-marker|managed-header-marker-199|invalid-managed-marker-244/,
    );
  });
}

test('applies the console owner, fresh-login and origin rules to configuration routes', {
  timeout: 10000,
}, async (t) => {
  const hub = await setup(t);
  const { owner, visitor, workos, relayId } = hub;
  const configuration = { url: 'http://127.0.0.1:1/console-marker' };
  const body = { relayId, name: 'browser', configuration };
  const login = await hub.logIn();
  const headers = { cookie: cookieFrom(login.cookies), origin: hub.url };
  const created = await visitor('POST', collection, { body, headers });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const configPath = `${created.headers.location}/configuration`;
  const current = await visitor('GET', configPath, { headers });
  assert.equal(current.status, 200);
  const payload = { configuration, expectedRevision: current.body.revision };
  workos.state.authTime -= 60 * 60;
  const oldLogin = await hub.logIn();
  const old = { ...headers, cookie: cookieFrom(oldLogin.cookies) };
  const group = await owner('POST', '/api/v1/mcp-tool-groups', { body: { name: 'browser-fixture' } });
  await owner('POST', '/api/v1/users', { body: { email: 'listed@example.com', mcpToolGroupIds: [group.body.id] } });
  workos.state.user = { id: 'user_listed', email: 'listed@example.com', email_verified: true };
  workos.state.authTime = Math.ceil(Date.now() / 1000);
  const listedLogin = await hub.logIn();
  assert.equal(listedLogin.status, 302, JSON.stringify(listedLogin.body));
  const listed = { ...headers, cookie: cookieFrom(listedLogin.cookies) };
  const removePath = `${configPath}?expectedRevision=${current.body.revision}`;
  const requests = [
    { method: 'POST', route: collection, body },
    { method: 'GET', route: configPath },
    { method: 'PUT', route: configPath, body: payload },
    { method: 'DELETE', route: removePath },
  ] as const;
  for (const request of requests) {
    const { method, route } = request;
    const input = 'body' in request ? { body: request.body } : {};
    assert.equal((await visitor(method, route, input)).status, 401);
    assert.equal((await visitor(method, route, { ...input, headers: listed })).status, 403);
    if (method === 'GET') {
      assert.equal((await visitor(method, route, { headers: old })).status, 200);
    } else {
      assert.equal((await visitor(method, route, { ...input, headers: old })).body.code, 'fresh_login_needed');
      assert.equal(
        (await visitor(method, route, { ...input, headers: { ...headers, origin: 'https://other.example.com' } })).body
          .code,
        'wrong_origin',
      );
    }
  }
  const put = await visitor('PUT', configPath, { body: payload, headers });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(
    (await visitor('DELETE', `${configPath}?expectedRevision=${put.body.revision}`, { headers })).status,
    204,
  );
});

test('CLI uses the local socket for all four actions and reports private state', { timeout: 15000 }, async (t) => {
  const { hub, paths, relayPaths: files } = await setup(t);
  await hub.ownerServer.listen({ path: paths.ownerSocket });
  const run = async (...args: string[]): Promise<string> =>
    (
      await runFile(process.execPath, [new URL(import.meta.resolve('@exposemcp/hub/cli/main.ts')).pathname, ...args], {
        env: { ...process.env, DATA_DIR: dirname(paths.database) },
      })
    ).stdout;
  const url = 'http://127.0.0.1:1/cli-marker';
  const added = JSON.parse(
    await run('mcps', 'add', 'private-cli', '--relay', 'managed', '--url', url, '--header', 'X-Test: value', '--json'),
  );
  assert.equal(added.exposed, false);
  const config = JSON.parse(await run('mcps', 'config', 'private-cli', '--json'));
  assert.deepEqual(config.configuration, { url, type: 'http', headers: { 'X-Test': 'value' } });
  const edited = JSON.parse(
    await run(
      'mcps',
      'edit',
      'private-cli',
      '--type',
      'sse',
      '--remove-header',
      'x-TEST',
      '--header',
      'Other: new',
      '--json',
    ),
  );
  assert.deepEqual(edited.configuration, { url, type: 'sse', headers: { Other: 'new' } });
  await writeFile(
    files.config,
    JSON.stringify({ mcpServers: { 'private-cli': { url, headers: { Local: 'unseen' } } } }),
  );
  assert.match(await run('mcps', 'config', 'private-cli'), /hidden because the entry was written on the Relay/);
  await assert.rejects(run('mcps', 'edit', 'private-cli', '--type', 'sse'), /Give --url/);
  assert.match(await run('mcps', 'edit', 'private-cli', '--url', url), /old headers were replaced/);
  const uninstalled = JSON.parse(await run('mcps', 'uninstall', 'private-cli', '--json'));
  assert.equal(uninstalled.id, added.id);
  assert.equal(uninstalled.exposed, false);
  for (const action of ['add', 'config', 'edit', 'uninstall', 'remove']) {
    assert.match(await run('mcps', action, '--help'), action === 'remove' ? /In the Hub:/ : /On the Relay:/);
  }
});

test('maps refusals, hides before failure, audits it, and blocks concurrent exposure', {
  timeout: 10000,
}, async (t) => {
  const hub = await startTestHub(t);
  const revision = 'a'.repeat(64);
  const configuration = { url: 'https://example.invalid/local', type: 'http' as const };
  const done: ManagedResult = {
    status: 'done',
    configuration: { transport: 'http', hidden: false, entry: configuration, headerNames: [], revision },
  };
  let addRefusal: ManagedRefusalCode = 'failed';
  let block = false;
  const sent = Promise.withResolvers<void>();
  const respond = Promise.withResolvers<ManagedResult>();
  const relay = await hub.connectRelay('controlled', [online('guard', ['echo'])], undefined, {
    managementLevel: () => 'url',
    manage: async ({ operation }): Promise<ManagedResult> => {
      if (operation.action === 'add') {
        return { status: 'refused', code: addRefusal };
      }
      if (operation.action === 'read') {
        return done;
      }
      assert.equal(block, true);
      sent.resolve();
      return respond.promise;
    },
  });
  const { owner } = hub;
  assert.equal(
    (await owner('POST', collection, { body: { relayId: 'missing', name: 'new', configuration } })).body.code,
    'relay_not_found',
  );
  for (const [refusal, status, code] of [
    ['not_allowed', 409, 'relay_management_not_allowed'],
    ['name_taken', 409, 'mcp_name_taken'],
    ['not_found', 404, 'mcp_not_found'],
    ['changed', 409, 'resource_changed'],
    ['invalid', 422, 'validation_failed'],
    ['failed', 502, 'relay_change_failed'],
  ] as const) {
    addRefusal = refusal;
    const result = await owner('POST', collection, { body: { relayId: relay.id, name: 'new', configuration } });
    assert.deepEqual([result.status, result.body.code], [status, code]);
  }
  const { id } = await hub.expose('guard');
  const record = `${collection}/${id}`;
  const endpoint = `${record}/configuration`;
  block = true;
  const expectedRevision = revision;
  const updatedConfiguration = { ...configuration, url: 'https://example.invalid/another' };
  const change = owner('PUT', endpoint, { body: { configuration: updatedConfiguration, expectedRevision } });
  await sent.promise;
  assert.equal((await owner('GET', record)).body.exposed, false);
  assert.equal((await owner('PATCH', record, { body: { exposed: true } })).body.code, 'resource_changed');
  assert.equal((await owner('DELETE', `${endpoint}?expectedRevision=${revision}`)).body.code, 'resource_changed');
  respond.resolve({ status: 'refused', code: 'failed' });
  const result = await change;
  assert.equal(result.body.code, 'relay_change_failed');
  assert.equal((await owner('GET', record)).body.exposed, false);
  await waitFor(async () => {
    const files = await readdir(hub.paths.logs);
    const content = (await Promise.all(files.map((name) => readFile(join(hub.paths.logs, name), 'utf8')))).join('');
    return content.includes(result.body.requestId) && content.includes('configuration');
  });
  assert.equal((await owner('PATCH', record, { body: { exposed: true } })).status, 200);
  relay.relay.close();
  await waitFor(async () => (await owner('GET', `/api/v1/relays/${relay.id}`)).body.managementLevel === null);
  assert.equal((await owner('GET', endpoint)).body.code, 'relay_offline');
});

test('mcps config sanitizes visible and hidden Relay text in the terminal', async (t) => {
  const api = new OwnerApi('/unused/socket');
  t.mock.method(api, 'list', async () => [{ name: 'demo', id: 'mcp_demo' }]);
  const red = '\u001b[31m';
  const reset = '\u001b[0m';
  const shown = {
    transport: 'http',
    hidden: false,
    configuration: { url: `https://example.invalid/${red}mcp${reset}`, headers: { [`X-${red}Name`]: `value${reset}` } },
    headerNames: [],
  };
  const hidden = { transport: 'sse', hidden: true, configuration: null, headerNames: [`a${red}`, `${reset}b`] };
  let hiddenResponse = false;
  t.mock.method(api, 'call', async () => (hiddenResponse ? hidden : shown));
  const cmd = mcpCommands['mcps config'];
  assert.ok(cmd);
  const input = { api, args: ['demo'], options: {}, paths: hubPaths(tmpdir()) };
  assert.equal((await cmd.run(input)).text, 'Transport: http\nAddress: https://example.invalid/mcp\nX-Name: value');
  hiddenResponse = true;
  assert.equal(
    (await cmd.run(input)).text,
    'Transport: sse\nAddress and header values are hidden because the entry was written on the Relay.\nHeaders: a, b',
  );
});

for (const type of ['http', 'sse'] as const) {
  test(`keeps encrypted ${type} secrets scoped and rotates an exposed MCP without hiding it`, {
    timeout: 15000,
  }, async (t) => {
    const marker = 'managed-plain-marker-318';
    const second = 'managed-rotated-marker-661';
    const observed: string[] = [];
    const targets = await startTargets(t, (request) => {
      const header = request.headers.authorization;
      const query = new URL(request.url ?? '/', 'http://localhost').searchParams.get('token');
      if (header || query) {
        observed.push(header ?? query ?? '');
      }
    });
    const hub = await setup(t);
    const { owner, relayId } = hub;
    const relay = await owner('GET', `/api/v1/relays/${relayId}`);
    assert.equal(relay.body.encryptionKey.crv, 'P-256');
    const ref = '$' + '{TOKEN}';
    const url = `${targets[type]}?token=${ref}`;
    const configuration = { url, type, headers: { Authorization: `Bearer ${ref}` } };
    const name = 'secured';
    const encrypt = (value: string, address: string = url) =>
      encryptMcpSecret(relay.body.encryptionKey, { relayId, mcp: name, address, name: 'TOKEN', value });
    const first = await encrypt(marker);
    const rejected = await owner('POST', collection, { body: { name, relayId, configuration } });
    assert.equal(rejected.body.code, 'validation_failed');
    assert.deepEqual(rejected.body.errors, [{ field: 'secrets', message: 'Missing secrets: TOKEN.' }]);
    const ownerLogin = await hub.logIn();
    const headers = { cookie: cookieFrom(ownerLogin.cookies), origin: hub.url };
    const added = await hub.visitor('POST', collection, {
      headers,
      body: { relayId, name, configuration, secrets: [first] },
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const record = `${collection}/${added.body.id}`;
    const endpoint = `${record}/configuration`;
    await waitFor(async () => observed.includes(`Bearer ${marker}`));
    await waitFor(async () => (await owner('GET', record)).body.status === 'online');
    const hostname = 'mcp-secured.example.com';
    await hub.expose(name, hostname);
    const { body: key } = await owner('POST', '/api/v1/api-keys', {
      body: {
        name: 'managed-secret-test',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        access: [{ mcpId: added.body.id }],
      },
    });
    const called = await hub.mcp(hostname, key.key, 'tools/call', { name: 'echo', arguments: {} });
    assert.equal(called.body.result?.content?.[0]?.text, `${type}-target`, JSON.stringify(called.body));
    const read = await owner('GET', endpoint);
    assert.deepEqual(read.body.secretNames, ['TOKEN']);
    assert.deepEqual(read.body.configuration, configuration);
    const rotated = await encrypt(second);
    const rotate = await owner('PUT', endpoint, {
      body: { configuration, expectedRevision: read.body.revision, secrets: [rotated] },
    });
    assert.equal(rotate.status, 200, JSON.stringify(rotate.body));
    await waitFor(async () => observed.includes(`Bearer ${second}`));
    assert.equal((await owner('GET', record)).body.exposed, true);
    const headersOnly = { ...configuration, headers: { Authorization: `Token ${ref}` } };
    const updated = await owner('PUT', endpoint, {
      body: { configuration: headersOnly, expectedRevision: rotate.body.revision },
    });
    assert.equal(updated.status, 200);
    await waitFor(async () => observed.includes(`Token ${second}`));
    assert.equal((await owner('GET', record)).body.exposed, true);
    const newAddress = `${url}&target=next`;
    const moved = { ...configuration, url: newAddress };
    const revision = updated.body.revision;
    const missing = await owner('PUT', endpoint, { body: { configuration: moved, expectedRevision: revision } });
    assert.equal(missing.body.code, 'validation_failed');
    const wrongAddress = await owner('PUT', endpoint, {
      body: { configuration: moved, expectedRevision: revision, secrets: [rotated] },
    });
    assert.equal(wrongAddress.body.code, 'secret_not_readable');
    const movedResult = await owner('PUT', endpoint, {
      body: { configuration: moved, expectedRevision: revision, secrets: [await encrypt(second, newAddress)] },
    });
    assert.equal(movedResult.status, 200, JSON.stringify(movedResult.body));
    assert.equal((await owner('GET', record)).body.exposed, false);
    const mode = (await import('node:fs/promises')).stat;
    assert.equal((await mode(hub.relayPaths.hubMcps)).mode & 0o777, 0o600);
    assert.equal((await owner('DELETE', `${endpoint}?expectedRevision=${movedResult.body.revision}`)).status, 204);
    assert.deepEqual(JSON.parse(await readFile(hub.relayPaths.hubMcps, 'utf8')), { mcps: {} });
    const responseText = JSON.stringify([
      added.body,
      read.body,
      rotate.body,
      updated.body,
      missing.body,
      wrongAddress.body,
      movedResult.body,
    ]);
    const logFiles = await readdir(hub.paths.logs);
    const audit = (await Promise.all(logFiles.map((file) => readFile(join(hub.paths.logs, file), 'utf8')))).join('');
    const database = (await readFile(hub.paths.database)).toString();
    const data = [responseText, audit, database, JSON.stringify(hub.events), ...hub.relayLogs].join('');
    for (const secret of [marker, second, first.encryptedValue, rotated.encryptedValue]) {
      assert.equal(data.includes(secret), false);
    }
  });
}

test('CLI encrypts every secret from a pipe in first-reference order', { timeout: 10000 }, async (t) => {
  const { hub, paths, relayPaths: data } = await setup(t);
  await hub.ownerServer.listen({ path: paths.ownerSocket });
  const { spawn } = await import('node:child_process');
  const bin = new URL(import.meta.resolve('@exposemcp/hub/cli/main.ts')).pathname;
  const child = spawn(
    process.execPath,
    [
      bin,
      'mcps',
      'add',
      'pipe',
      '--relay',
      'managed',
      '--url',
      'http://127.0.0.1:1/?first=' + '$' + '{FIRST}',
      '--header',
      'Authorization: Bearer ' + '$' + '{SECOND}',
      '--json',
    ],
    {
      env: { ...process.env, DATA_DIR: dirname(paths.database) },
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.stdin.end('pipe-first-marker\npipe-second-marker\n');
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stderr);
  assert.doesNotMatch(stdout + stderr, /pipe-first-marker|pipe-second-marker/);
  assert.deepEqual(JSON.parse(await readFile(data.hubMcps, 'utf8')).mcps.pipe.secrets, {
    FIRST: 'pipe-first-marker',
    SECOND: 'pipe-second-marker',
  });
});

test('manages real stdio MCPs, protects exposure and rotates transport-bound secrets', {
  timeout: 20000,
}, async (t) => {
  const target = await startTargets(t);
  const hub = await setup(t, 'all');
  const { owner, relayId } = hub;
  const folder = dirname(hub.relayPaths.config);
  const command = join(folder, 'm4-command-marker');
  const shellMarker = join(folder, 'm4-shell-must-not-run');
  await symlink(process.execPath, command);
  const fixture = new URL(import.meta.resolve('@exposemcp/relay/testing/stdio-mcp.ts')).pathname;
  const ref = '$' + '{MCP_TEST_TOKEN}';
  const plain = 'm4-initial-secret-marker';
  const rotated = 'm4-rotated-secret-marker';
  const extraArgs = ['m4-argument-marker with spaces', `; touch ${shellMarker}`];
  const configuration = {
    command,
    args: [fixture, '--verify', ...extraArgs],
    env: { TOKEN: ref, SAMPLE: 'm4-env-marker', OTHER: 'ordinary' },
  };
  const peer = await owner('GET', `/api/v1/relays/${relayId}`);
  const forAddress = (address: string | null, value: string) =>
    encryptMcpSecret(peer.body.encryptionKey, {
      relayId,
      mcp: 'stdio-fixture',
      address,
      name: 'MCP_TEST_TOKEN',
      value,
    });
  const first = await forAddress(null, plain);
  const login = await hub.logIn();
  const headers = { cookie: cookieFrom(login.cookies), origin: hub.url };
  const added = await hub.visitor('POST', collection, {
    headers,
    body: { relayId, name: 'stdio-fixture', configuration, secrets: [first] },
  });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const record = `${collection}/${added.body.id}`;
  const endpoint = `${record}/configuration`;
  const get = async () => (await owner('GET', endpoint)).body;
  await waitFor(async () => (await owner('GET', record)).body.status === 'online');
  const hostname = 'mcp-stdio-fixture.example.com';
  await hub.expose('stdio-fixture', hostname);
  const { body: apiKey } = await owner('POST', '/api/v1/api-keys', {
    body: {
      name: 'stdio-fixture-key',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      access: [{ mcpId: added.body.id }],
    },
  });
  const verify = async (value: string, argv: string[]): Promise<number> => {
    await waitFor(async () => (await owner('GET', record)).body.status === 'online');
    const digest = createHash('sha256').update(value).digest('hex');
    const reply = await hub.mcp(hostname, apiKey.key, 'tools/call', { name: 'verify', arguments: { digest, argv } });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const decoded = JSON.parse(reply.body.result.content[0].text);
    assert.equal(decoded.valid, true);
    return decoded.pid;
  };
  const before = await get();
  assert.equal(before.transport, 'stdio');
  assert.deepEqual(before.envNames, ['TOKEN', 'SAMPLE', 'OTHER']);
  assert.deepEqual(before.secretNames, ['MCP_TEST_TOKEN']);
  assert.deepEqual(before.configuration, configuration);
  const initialPid = await verify(plain, extraArgs);
  await assert.rejects(stat(shellMarker), { code: 'ENOENT' });
  const update = async (newConfiguration: object, secrets?: object[]) =>
    owner('PUT', endpoint, {
      body: { configuration: newConfiguration, expectedRevision: (await get()).revision, secrets },
    });
  const refresh = await forAddress(null, rotated);
  assert.equal((await update(configuration, [refresh])).status, 200);
  assert.equal((await owner('GET', record)).body.exposed, true);
  const rotatedPid = await verify(rotated, extraArgs);
  assert.notEqual(rotatedPid, initialPid);
  assert.throws(() => process.kill(initialPid, 0), { code: 'ESRCH' });
  const reorderedEnv = { ...configuration, env: { OTHER: 'ordinary', SAMPLE: 'm4-env-marker', TOKEN: ref } };
  assert.equal((await update(reorderedEnv)).status, 200);
  assert.equal((await owner('GET', record)).body.exposed, true);
  const changedArgs = { ...configuration, args: [fixture, '--verify', ...extraArgs.toReversed()] };
  assert.equal((await update(changedArgs)).status, 200);
  assert.equal((await owner('GET', record)).body.exposed, false);
  await hub.expose('stdio-fixture', hostname);
  await verify(rotated, extraArgs.toReversed());
  const badEnv = { ...changedArgs, env: { ...configuration.env, REQUIRED: '$' + '{NEW_TOKEN}' } };
  const failed = await update(badEnv);
  assert.equal(failed.body.code, 'validation_failed');
  assert.equal((await owner('GET', record)).body.exposed, false);
  for (const type of ['http', 'sse'] as const) {
    const url = target[type];
    const addressSettings = { url, type, headers: { Authorization: ref } };
    assert.equal((await update(addressSettings, [refresh])).body.code, 'secret_not_readable');
    assert.equal((await update(addressSettings, [await forAddress(url, rotated)])).status, 200);
    assert.equal((await get()).transport, type);
  }
  assert.equal((await update(configuration)).body.code, 'validation_failed');
  assert.equal((await update(configuration, [refresh])).status, 200);
  await hub.expose('stdio-fixture', hostname);
  const lastPid = await verify(rotated, extraArgs);
  const spec = (await owner('GET', '/api/v1/openapi.json')).body;
  assert.match(JSON.stringify(spec.paths[collection].post.requestBody), /command/);
  assert.match(JSON.stringify(spec.paths[collection].post.requestBody), /url/);
  await hub.mcp(hostname, apiKey.key, 'tools/call', { name: 'exit', arguments: {} });
  await waitFor(() => hub.relayLogs.some((line) => line.includes('Stopping with [redacted]')));
  assert.match(hub.relayLogs.join(''), /Starting with \[redacted\]/);
  const removed = await owner('DELETE', `${endpoint}?expectedRevision=${(await get()).revision}`);
  assert.equal(removed.status, 204, JSON.stringify(removed.body));
  assert.throws(() => process.kill(lastPid, 0), { code: 'ESRCH' });
  assert.equal((await owner('GET', record)).body.exposed, false);
  const logFiles = await readdir(hub.paths.logs);
  const audit = (await Promise.all(logFiles.map((file) => readFile(join(hub.paths.logs, file), 'utf8')))).join('');
  const combined = [
    audit,
    JSON.stringify(hub.events),
    ...hub.relayLogs,
    (await readFile(hub.paths.database)).toString(),
  ].join('');
  assert.doesNotMatch(combined, /m4-argument-marker|m4-env-marker|m4-initial-secret-marker|m4-rotated-secret-marker/);
  assert.doesNotMatch(
    [audit, JSON.stringify(hub.events), (await readFile(hub.paths.database)).toString()].join(''),
    /m4-command-marker/,
  );
  assert.ok(!combined.includes(first.encryptedValue));
  assert.ok(!combined.includes(refresh.encryptedValue));
});

test('rejects a new command at the Hub for a URL-level Relay', async (t) => {
  const { owner, relayId, events } = await setup(t);
  const result = await owner('POST', collection, {
    body: { relayId, name: 'blocked', configuration: { command: 'no-such-program' } },
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.code, 'relay_management_not_allowed');
  assert.ok(!events.some(({ event, mcp }) => event === 'relay_management_sent' && mcp === 'blocked'));
});

test('command CLI handles --arg=-y, environment edits, and switching between entry kinds', {
  timeout: 15000,
}, async (t) => {
  const { hub, paths, relayPaths: relayFiles } = await setup(t, 'all');
  await hub.ownerServer.listen({ path: paths.ownerSocket });
  const { spawn } = await import('node:child_process');
  const bin = new URL(import.meta.resolve('@exposemcp/hub/cli/main.ts')).pathname;
  const env = { ...process.env, DATA_DIR: dirname(paths.database) };
  const run = (...args: string[]) => runFile(process.execPath, [bin, 'mcps', ...args], { env });
  const a = '$' + '{ARG_TOKEN}';
  const b = '$' + '{ENV_TOKEN}';
  const child = spawn(
    process.execPath,
    [
      bin,
      'mcps',
      'add',
      'command-cli',
      '--relay',
      'managed',
      '--command',
      '/does-not-exist/m4-cli',
      '--arg=-y',
      `--arg=${a}`,
      '--env',
      `TOKEN=${b}`,
      '--env',
      'OLD=one',
      '--json',
    ],
    { env },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.stdin.end('m4-arg-secret\nm4-env-secret\n');
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stderr);
  assert.match(stderr, /runs as the user of the Relay/);
  assert.doesNotMatch(stdout + stderr, /m4-arg-secret|m4-env-secret/);
  assert.deepEqual(JSON.parse(await readFile(relayFiles.hubMcps, 'utf8')).mcps['command-cli'].secrets, {
    ARG_TOKEN: 'm4-arg-secret',
    ENV_TOKEN: 'm4-env-secret',
  });
  const config = JSON.parse((await run('config', 'command-cli', '--json')).stdout);
  assert.deepEqual(config.configuration.args, ['-y', a]);
  assert.deepEqual(config.secretNames, ['ARG_TOKEN', 'ENV_TOKEN']);
  const edited = await run(
    'edit',
    'command-cli',
    '--arg=two words',
    '--remove-env',
    'OLD',
    '--env',
    'NEW=value',
    '--json',
  );
  assert.match(edited.stderr, /runs as the user of the Relay/);
  assert.deepEqual(JSON.parse(edited.stdout).configuration, {
    command: '/does-not-exist/m4-cli',
    args: ['two words'],
    env: { TOKEN: b, NEW: 'value' },
  });
  const separated = await run('edit', 'command-cli', '--arg', '-y', '--json');
  assert.deepEqual(JSON.parse(separated.stdout).configuration.args, ['-y']);
  await assert.rejects(run('edit', 'command-cli', '--url', 'http://127.0.0.1:1/', '--env', 'A=B'), /not both/);
  const url = JSON.parse((await run('edit', 'command-cli', '--url', 'http://127.0.0.1:1/', '--json')).stdout);
  assert.deepEqual(url.configuration, { url: 'http://127.0.0.1:1/', type: 'http' });
  const command = JSON.parse(
    (await run('edit', 'command-cli', '--command', '/does-not-exist/m4-other', '--json')).stdout,
  );
  assert.deepEqual(command.configuration, { command: '/does-not-exist/m4-other' });
  const help = (await run('add', '--help')).stdout;
  for (const example of ['--command npx', '--command uvx', '--command docker --arg run', '--arg=-y']) {
    assert.ok(help.includes(example));
  }
  assert.match((await run('uninstall', 'command-cli')).stdout, /Uninstalled/);
});

test('returns the selected entry field and actionable validation message from the Hub API', async (t) => {
  const { owner, relayId } = await setup(t, 'all');
  const result = await owner('POST', collection, {
    body: {
      name: 'entry-errors',
      relayId,
      configuration: {
        url: 'https://example.invalid/mcp',
        headers: { Authorization: 'private-marker-authorization' },
      },
    },
  });
  assert.equal(result.status, 422);
  assert.deepEqual(result.body.errors, [
    { field: 'configuration.headers.Authorization', message: 'Use a secret reference in this header.' },
  ]);
  assert.doesNotMatch(JSON.stringify(result.body), /private-marker-authorization/);
});
