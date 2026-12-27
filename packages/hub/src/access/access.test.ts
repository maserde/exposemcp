import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '../db/database.ts';
import { canRemember } from '../modules/credentials/client-app.ts';
import { online, startTestHub, waitFor } from '../testing/start-test-hub.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
type TestResponse = Awaited<ReturnType<TestHub['owner']>>;
type ExposedMcp = Awaited<ReturnType<TestHub['expose']>>;

interface ToolListBody {
  result: { tools: NamedTool[] };
}
interface NamedTool {
  name: string;
}
interface ToolListResponse {
  body: ToolListBody;
}
interface AccessFixture extends TestHub {
  relay: Awaited<ReturnType<TestHub['connectRelay']>>;
  files: ExposedMcp;
  db: ExposedMcp;
  createKey: (access: object[], expiresAt?: string) => Promise<TestResponse>;
  toolId: (mcpId: string, name: string) => Promise<string>;
  readLogs: (type: string) => Promise<any[]>;
}

const inAnHour = (): string => new Date(Date.now() + 3_600_000).toISOString();
const names = (response: ToolListResponse): string[] => response.body.result.tools.map(({ name }) => name);

async function setup(t: TestContext): Promise<AccessFixture> {
  const hub = await startTestHub(t);
  const relay = await hub.connectRelay('home', [online('files', ['read', 'write']), online('db', ['query'])]);
  const [files, db] = [await hub.expose('files'), await hub.expose('db')];
  const createKey = async (access: object[], expiresAt: string = inAnHour()): Promise<TestResponse> =>
    hub.owner('POST', '/api/v1/api-keys', { body: { name: 'script', expiresAt, access } });
  const toolId = async (mcpId: string, name: string): Promise<string> =>
    (await hub.owner('GET', `/api/v1/mcps/${mcpId}/tools`)).body.items.find((tool: any) => tool.name === name)?.id;
  const readLogs = async (type: string): Promise<any[]> => {
    const files = (await readdir(hub.paths.logs)).filter((file) => file.startsWith(`${type}-2`));
    const texts = await Promise.all(files.map((file) => readFile(join(hub.paths.logs, file), 'utf8')));
    return texts
      .join('')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };
  return { ...hub, relay, files, db, createKey, toolId, readLogs };
}

test('an API key works only for its MCP, and only for its tools', async (t) => {
  const { files, db, createKey, toolId, mcp, readLogs } = await setup(t);
  const created = await createKey([{ mcpId: files.id, toolIds: [await toolId(files.id, 'read')] }]);
  assert.equal(created.status, 201);
  assert.equal(created.headers.location, `/api/v1/api-keys/${created.body.id}`);
  const { key } = created.body;
  assert.deepEqual(names(await mcp(files.hostname, key, 'tools/list')), ['read']);
  assert.match(JSON.stringify((await mcp(files.hostname, key, 'tools/call', { name: 'read' })).body), /ran read/);

  const blocked = (await mcp(files.hostname, key, 'tools/call', { name: 'write' })).body.error;
  const unknown = (await mcp(files.hostname, key, 'tools/call', { name: 'nothing' })).body.error;
  assert.equal(blocked.code, unknown.code);
  const neutral = (error: Pick<Error, 'message'>): string =>
    error.message.replace(/"(write|nothing)"/, 'X').replace(/requestId [\w-]+/, '');
  assert.equal(neutral(blocked), neutral(unknown), 'a blocked tool looks like an unknown one');

  const other = await mcp(db.hostname, key, 'tools/list');
  assert.deepEqual([other.status, other.body.code], [403, 'access_denied']);
  const audit = (await readLogs('audit')).filter(({ event }) => event === 'tool_called');
  assert.deepEqual(
    audit.map(({ tool, result }) => [tool, result]),
    [
      ['read', 'success'],
      ['write', 'denied'],
      ['nothing', 'denied'],
    ],
  );
  assert.deepEqual([audit[0].credentialName, audit[0].clientId, audit[0].mcp], ['script', null, 'files']);
});

test('the key is stored only as a hash, and stops working when it is revoked, deleted or expired', async (t) => {
  const { files, createKey, mcp, owner, paths } = await setup(t);
  const access = [{ mcpId: files.id }];
  const { key, id } = (await createKey(access)).body;
  assert.equal((await mcp(files.hostname, key, 'tools/list')).status, 200);
  for (const file of [paths.database, `${paths.database}-wal`]) {
    assert.ok(!(await readFile(file)).includes(key), file);
  }
  assert.equal((await owner('GET', `/api/v1/api-keys/${id}`)).body.key, undefined);

  await owner('PATCH', `/api/v1/api-keys/${id}`, { body: { status: 'revoked' } });
  assert.equal((await mcp(files.hostname, key, 'tools/list')).status, 401);
  const again = await owner('PATCH', `/api/v1/api-keys/${id}`, { body: { status: 'active' } });
  assert.deepEqual([again.status, again.body.code], [409, 'api_key_revoked']);

  const short = (await createKey(access, new Date(Date.now() + 150).toISOString())).body;
  assert.equal((await mcp(files.hostname, short.key, 'tools/list')).status, 200);
  await waitFor(async () => (await mcp(files.hostname, short.key, 'tools/list')).status === 401);
  assert.equal((await createKey(access, new Date(0).toISOString())).status, 422);
  assert.equal((await createKey([{ mcpId: 'mcp_x' }])).status, 422);
});

test('new tools stay blocked by default, and a removed tool stays blocked with future tools', async (t) => {
  const { files, createKey, toolId, mcp, relay, owner } = await setup(t);
  const normal = (await createKey([{ mcpId: files.id }])).body.key;
  const readOnly = [await toolId(files.id, 'read')];
  const future = (await createKey([{ mcpId: files.id, toolIds: readOnly, includeFutureTools: true }])).body.key;
  relay.report([online('files', ['read', 'write', 'erase'])]);
  await waitFor(async () => (await toolId(files.id, 'erase')) !== undefined);
  assert.deepEqual(names(await mcp(files.hostname, normal, 'tools/list')), ['read', 'write']);
  assert.deepEqual(names(await mcp(files.hostname, future, 'tools/list')), ['read', 'erase']);

  const pending = async (): Promise<any> =>
    (await owner('GET', '/api/v1/tools')).body.items
      .filter((tool: any) => tool.review !== 'reviewed')
      .map((tool: any) => [tool.name, tool.review]);
  assert.deepEqual(await pending(), [['erase', 'new']]);
  await owner('PATCH', `/api/v1/tools/${await toolId(files.id, 'erase')}`, { body: { review: 'reviewed' } });
  assert.deepEqual(await pending(), []);
  const changed = online('files', ['read', 'write', 'erase']);
  changed.tools[0]!.description = 'Now also sends the file away';
  relay.report([changed]);
  await waitFor(async () => (await pending()).length === 1);
  assert.deepEqual(await pending(), [['read', 'changed']]);
  assert.deepEqual(names(await mcp(files.hostname, normal, 'tools/list')), ['read', 'write'], 'it keeps working');
});

test('access to an MCP without known tools is refused, except with future tools', async (t) => {
  const { connectRelay, createKey, expose } = await setup(t);
  await connectRelay('office', [{ ...online('ide', []), status: 'offline' }]);
  const { id: mcpId } = await expose('ide');
  const refused = await createKey([{ mcpId }]);
  assert.equal(refused.status, 422);
  assert.match(refused.body.errors[0].message, /"ide" has no known tools yet/);
  assert.equal((await createKey([{ mcpId, includeFutureTools: true }])).status, 201);
  assert.equal((await createKey([{ mcpId, toolIds: [] }])).status, 201, 'an explicit choice');
});

test('an OAuth client must be approved, and its token works for one MCP only', async (t) => {
  const { files, db, mcp, owner, workos } = await setup(t);
  const token = await workos.mcpToken(files.hostname);
  const waiting = await mcp(files.hostname, token, 'tools/list');
  assert.deepEqual([waiting.status, waiting.body.code], [403, 'client_not_approved']);
  await Promise.all([1, 2, 3].map(() => mcp(files.hostname, token, 'tools/list')));
  const { items } = (await owner('GET', '/api/v1/clients?status=pending')).body;
  assert.equal(items.length, 1);
  const [client] = items;
  assert.deepEqual(
    [client.name, client.userEmail, client.redirectUris, client.requestedMcpId],
    ['Claude', 'Owner@example.com', ['https://claude.ai/callback'], files.id],
  );
  const approve = { status: 'active', access: [{ mcpId: files.id }, { mcpId: db.id }] };
  await owner('PATCH', `/api/v1/clients/${client.id}`, { body: approve });
  assert.deepEqual(names(await mcp(files.hostname, token, 'tools/list')), ['read', 'write']);

  assert.equal((await mcp(db.hostname, token, 'tools/list')).status, 401, 'the token is for another MCP');
  assert.equal((await mcp(db.hostname, await workos.mcpToken(db.hostname), 'tools/list')).status, 200);
  await owner('PATCH', `/api/v1/clients/${client.id}`, { body: { status: 'revoked' } });
  assert.equal((await mcp(files.hostname, token, 'tools/list')).body.code, 'access_denied');
});

test('a remembered app keeps its access when it registers again, and other apps do not get it', async (t) => {
  const { files, db, mcp, owner, workos, events } = await setup(t);
  const google = ['https://oauth.example.com/r/1', 'https://oauth.example.com/a/1'];
  const register = (id: string, uris: string[]): number =>
    workos.state.apps.push({ client_id: id, name: 'Google', redirect_uris: uris.map((uri) => ({ uri })) });
  const list = async (id: string, { hostname }: ExposedMcp = files): Promise<TestResponse> =>
    mcp(hostname, await workos.mcpToken(hostname, { client_id: id }), 'tools/list');
  register('first', google);
  await list('first');
  const [client] = (await owner('GET', '/api/v1/clients')).body.items;
  const change = (body: object): Promise<TestResponse> => owner('PATCH', `/api/v1/clients/${client.id}`, { body });
  await change({ status: 'active', access: [{ mcpId: files.id }] });
  register('second', google);
  assert.equal((await list('second')).body.code, 'client_not_approved', 'nothing is remembered by default');

  assert.equal((await change({ rememberApp: true })).body.rememberApp, true);
  register('third', google.toReversed());
  assert.deepEqual(names(await list('third')), ['read', 'write']);
  assert.deepEqual(names(await list('first')), ['read', 'write'], 'both registrations work at the same time');
  assert.equal((await list('third', db)).body.code, 'access_denied');
  assert.ok(events.some(({ event, clientId }) => event === 'client_recognized' && clientId === 'third'));

  register('more', [...google, 'https://evil.example.com/']);
  register('less', google.slice(1));
  for (const id of ['more', 'less', 'unknown']) {
    assert.equal((await list(id)).body.code, 'client_not_approved', id);
  }
  await change({ status: 'revoked' });
  register('fourth', google);
  for (const id of ['first', 'third', 'fourth']) {
    assert.equal((await list(id)).body.code, 'access_denied', id);
  }
});

test('an app can be remembered only by public https addresses', () => {
  assert.ok(canRemember(['https://claude.ai/callback']));
  for (const uri of [
    'http://claude.ai/',
    'https://localhost/',
    'https://a.localhost/',
    'https://127.0.0.1:9/',
    'https://[::1]/',
    'cursor://login',
    'nonsense',
  ]) {
    assert.ok(!canRemember(['https://claude.ai/callback', uri]), uri);
  }
  assert.ok(!canRemember([]));
});

test('refuses every token that is not valid, and tells the client where to log in', async (t) => {
  const { files, mcp, workos, events } = await setup(t);
  const { hostname } = files;
  const [head, , signature] = (await workos.mcpToken(hostname)).split('.');
  const [, otherBody] = (await workos.mcpToken(hostname, { sub: 'user_other' })).split('.');
  const bad = {
    none: null,
    'unknown key': `mcpk_${'x'.repeat(43)}`,
    text: 'nonsense',
    expired: await workos.mcpToken(hostname, {}, -60),
    'changed content': [head, otherBody, signature].join('.'),
    'other issuer': await workos.mcpToken(hostname, { iss: 'https://evil.example.com' }),
    'login token of the Hub': await workos.sign({ sub: 'user_owner', client_id: 'client_claude' }, 300),
    'AI agent': await workos.mcpToken(hostname, { sub_profile: 'ai_agent' }),
    'without client': await workos.mcpToken(hostname, { client_id: undefined }),
  };
  for (const [name, token] of Object.entries(bad)) {
    const response = await mcp(hostname, token, 'tools/list');
    assert.equal(response.status, 401, name);
    if (name === 'expired') {
      assert.equal(typeof response.body.requestId, 'string');
      assert.ok(
        events.some(({ event, requestId }) => event === 'token_refused' && requestId === response.body.requestId),
      );
    }
    assert.match(
      String(response.headers['www-authenticate']),
      /resource_metadata="https:\/\/mcp-files\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"/,
    );
  }
});

test('says that WorkOS is not reachable, instead of asking for a new login', async (t) => {
  const { files, mcp, workos, events } = await setup(t);
  const token = await workos.mcpToken(files.hostname);
  workos.state.online = false;
  const response = await mcp(files.hostname, token, 'tools/list');
  assert.deepEqual([response.status, response.body.code], [503, 'integration_unavailable']);
  assert.ok(events.some(({ event, error }) => event === 'workos_failed' && error.message));
});

test('each hostname offers only what belongs to it', async (t) => {
  const { files, visitor, mcp, owner, createKey, workos } = await setup(t);
  const on = (host: string, path: string): Promise<TestResponse> => visitor('GET', path, { headers: { host } });
  const metadata = await on(files.hostname, '/.well-known/oauth-protected-resource/mcp');
  assert.equal(metadata.body.resource, 'https://mcp-files.example.com/mcp');
  assert.deepEqual(metadata.body.authorization_servers, [workos.settings.authkitUrl]);
  const server = await on(files.hostname, '/.well-known/oauth-authorization-server');
  assert.equal(server.body.issuer, workos.settings.authkitUrl);
  for (const path of ['/auth/login', '/api/v1/session', '/api/v1/relays']) {
    assert.equal((await on(files.hostname, path)).status, 404, path);
  }
  assert.equal((await mcp('127.0.0.1', null, 'tools/list')).status, 404, 'the Hub is not an MCP');

  const { key } = (await createKey([{ mcpId: files.id }])).body;
  await owner('PATCH', `/api/v1/mcps/${files.id}`, { body: { exposed: false } });
  const [hidden, unknown] = [await mcp(files.hostname, key, 'tools/list'), await mcp('no.example.com', key, 'x')];
  assert.deepEqual([hidden.status, hidden.body.detail], [404, unknown.body.detail]);
  assert.equal((await on(files.hostname, '/.well-known/oauth-protected-resource')).status, 404);
});

test('a hostname belongs to one MCP, and removing a Relay removes its MCPs and access', async (t) => {
  const { files, db, owner, createKey, relay } = await setup(t);
  const taken = await owner('PATCH', `/api/v1/mcps/${db.id}`, { body: { hostname: files.hostname } });
  assert.deepEqual([taken.status, taken.body.code], [409, 'hostname_taken']);
  assert.equal((await owner('PATCH', `/api/v1/mcps/${db.id}`, { body: { hostname: 'Not a host' } })).status, 422);
  assert.equal((await owner('DELETE', `/api/v1/mcps/${db.id}`)).body.code, 'mcp_in_use');
  const { id } = (await createKey([{ mcpId: files.id }])).body;
  assert.equal((await owner('DELETE', `/api/v1/relays/${relay.id}`)).status, 204);
  assert.deepEqual((await owner('GET', '/api/v1/mcps')).body.items, []);
  assert.deepEqual((await owner('GET', `/api/v1/api-keys/${id}`)).body.access, []);
});

test('writes inputs only when it is turned on, and encrypted', async (t) => {
  const { files, mcp, owner, createKey, readLogs } = await setup(t);
  const { key } = (await createKey([{ mcpId: files.id }])).body;
  const call = (path: string): Promise<TestResponse> =>
    mcp(files.hostname, key, 'tools/call', { name: 'read', arguments: { path } });
  await call('/first');
  assert.deepEqual(await readLogs('audit-inputs'), []);
  await owner('PATCH', `/api/v1/mcps/${files.id}`, { body: { logInputs: true } });
  await call('/second');
  const inputs = await readLogs('audit-inputs');
  assert.equal(inputs.length, 1);
  assert.ok(!JSON.stringify(inputs).includes('/second'));
  const changes = (await readLogs('audit')).filter(({ event }) => event === 'owner_change');
  const last = changes.at(-1);
  assert.deepEqual([last.actor, last.resourceId, last.details.method], ['local_cli', files.id, 'PATCH']);
  assert.equal(typeof last.requestId, 'string');
});

test('unknown addresses, broken JSON and wrong input give a problem response', async (t) => {
  const { url, owner } = await startTestHub(t);
  const missing = await fetch(new URL('/nothing', url));
  assert.deepEqual([missing.status, ((await missing.json()) as { code: string }).code], [404, 'not_found']);
  const headers = { 'content-type': 'application/json' };
  const broken = await fetch(new URL('/api/v1/pairings', url), { method: 'POST', headers, body: '{' });
  assert.deepEqual([broken.status, ((await broken.json()) as { code: string }).code], [400, 'invalid_request']);
  const wrong = await owner('POST', '/api/v1/api-keys', { body: { name: '', access: [] } });
  assert.deepEqual([wrong.status, wrong.body.errors.map(({ field }: any) => field)], [422, ['name', 'expiresAt']]);
  const { body } = await owner('GET', '/api/v1/openapi.json');
  assert.ok(body.paths['/api/v1/api-keys'].post.requestBody);
});

/** Verifies that invalid stored expiries have the same response as an expired key. */
test('refuses an API key with a missing or invalid saved expiry', async (t: TestContext): Promise<void> => {
  const { files, createKey, mcp, paths } = await setup(t);
  const created = await createKey([{ mcpId: files.id }]);
  assert.equal(created.status, 201);
  const { id, key } = created.body;
  const db = openDatabase(paths.database);
  t.after(() => db.destroy());
  assert.equal((await mcp(files.hostname, key, 'tools/list')).status, 200);
  for (const expiresAt of [new Date(0).toISOString(), null, 'not a date']) {
    await db.updateTable('credentials').set({ expires_at: expiresAt }).where('id', '=', id).executeTakeFirstOrThrow();
    const response = await mcp(files.hostname, key, 'tools/list');
    assert.deepEqual([response.status, response.body.code], [401, 'unauthenticated'], String(expiresAt));
  }
});

/** Verifies that signed tokens with malformed identity claims are rejected and logged without token material. */
test('refuses malformed WorkOS identity claims without logging the token', async (t: TestContext): Promise<void> => {
  const { files, mcp, workos, events } = await setup(t);
  for (const claims of [{ sub: '' }, { client_id: '' }, { client_id: 42 }, { client_id: null }]) {
    const token = await workos.mcpToken(files.hostname, claims);
    const offset = events.length;
    const response = await mcp(files.hostname, token, 'tools/list');
    assert.equal(response.status, 401);
    const entries = events.slice(offset);
    assert.ok(
      entries.some(
        ({ event, msg, message, requestId }) =>
          event === 'token_refused' &&
          typeof requestId === 'string' &&
          (msg ?? message) === 'Refused a token with an invalid sub or client_id claim',
      ),
    );
    assert.equal(JSON.stringify(entries).includes(token), false, 'logs must not contain the signed token');
  }
});
