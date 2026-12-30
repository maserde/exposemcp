import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { CredentialRepository } from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import { Browser, hasStoredLogin, type OAuthTestHub } from '@exposemcp/hub/testing/oauth-browser.ts';
import { startAccessHub, toolNames } from '@exposemcp/hub/testing/start-access-hub.ts';
import { startCliHub } from '@exposemcp/hub/testing/start-cli-hub.ts';
import { online, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';

const host = 'mcp-team.example.com';
const groups = '/api/v1/mcp-tool-groups';
const clients = '/api/v1/clients';
const person = { id: 'reader', email: 'reader@example.com', email_verified: true };

type Hub = Awaited<ReturnType<typeof startAccessHub>>;

/** Seeds a public address without changing the test issuer or contacting DNS. */
async function enable(t: TestContext, hub: OAuthTestHub, id: string, hostname: string = host): Promise<void> {
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());

  await database
    .updateTable('mcp_tool_groups')
    .set({ link_hostname: hostname, link_enabled: 1 })
    .where('id', '=', id)
    .execute();
}

/** Creates a group whose one tool has a custom prefix. */
async function setup(t: TestContext): Promise<{ hub: Hub; browser: Browser; id: string; read: string }> {
  const hub = await startAccessHub(t);
  const read = await hub.toolId(hub.files.id, 'read');
  const access = [{ mcpId: hub.files.id, toolIds: [read] }];
  const created = await hub.owner('POST', groups, { body: { name: 'team', access } });
  assert.equal(created.status, 201);

  const id = created.body.id;
  await enable(t, hub, id);
  const body = { label: 'Team <script>', prefixes: [{ mcpId: hub.files.id, prefix: 'docs' }] };
  assert.equal((await hub.owner('PATCH', `${groups}/${id}`, { body })).status, 200);

  const browser = new Browser(hub);
  browser.resource = `https://${host}/mcp`;
  assert.equal((await browser.register()).status, 201);

  return { hub, browser, id, read };
}

/** Requires a successful browser exchange before using either token. */
async function connect(browser: Browser): Promise<{ access_token: string; refresh_token: string }> {
  const tokens = await browser.exchange(await browser.login());
  assert.equal(tokens.status, 200);

  return tokens;
}

/** Reads the only saved client and fails if a duplicate was created. */
async function onlyClient(hub: Hub): Promise<any> {
  const { items } = (await hub.owner('GET', clients)).body;
  assert.equal(items.length, 1);

  return items[0];
}

/** Changes only the specified fields through the management API. */
async function change(hub: Hub, path: string, body: object): Promise<void> {
  assert.equal((await hub.owner('PATCH', path, { body })).status, 200);
}

test('owner gets only the group and the same token follows added and removed tools', async (t) => {
  const { hub, browser, id, read } = await setup(t);
  const { access_token: token } = await connect(browser);
  const client = await onlyClient(hub);

  assert.deepEqual([client.requestedMcpId, client.access, client.mcpToolGroupIds], [null, [], [id]]);
  assert.deepEqual(toolNames(await hub.mcp(host, token, 'tools/list')), ['docs_read']);
  const call = await hub.mcp(host, token, 'tools/call', { name: 'docs_read', arguments: {} });
  assert.equal(call.body.result.content[0].text, 'ran read');

  await change(hub, `${groups}/${id}`, { access: [{ mcpId: hub.files.id }] });
  assert.deepEqual(toolNames(await hub.mcp(host, token, 'tools/list')), ['docs_read', 'docs_write']);
  const write = await hub.mcp(host, token, 'tools/call', { name: 'docs_write', arguments: {} });
  assert.equal(write.body.result.content[0].text, 'ran write');

  await change(hub, `${groups}/${id}`, { access: [{ mcpId: hub.files.id, toolIds: [read] }] });
  const denied = await hub.mcp(host, token, 'tools/call', { name: 'docs_write', arguments: {} });
  assert.equal(denied.body.error.code, -32602);
});

test('group consent escapes the label and writes no access or login before Allow', async (t) => {
  const { hub, browser } = await setup(t);
  const path = await browser.login();
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());
  const before = await database.selectFrom('oauth_records').selectAll().orderBy('id_hash').execute();

  const html = await (await browser.visit(path)).text();

  assert.match(html, /Team &lt;script&gt;/);
  assert.doesNotMatch(html, /Team <script>/);
  assert.match(html, /group of MCPs/);
  assert.match(html, /follows later changes/);
  assert.match(html, />docs_read</);
  assert.doesNotMatch(html, />docs_write</);
  assert.deepEqual(await database.selectFrom('oauth_records').selectAll().orderBy('id_hash').execute(), before);

  for (const table of ['credentials', 'credential_clients', 'credential_mcp_tool_groups', 'oauth_logins'] as const) {
    assert.deepEqual(await database.selectFrom(table).selectAll().execute(), []);
  }
});

test('concurrent first connections create one membership and one client_admitted audit and app event', async (t) => {
  const { hub, browser, id } = await setup(t);
  const second = new Browser(hub);
  second.client = browser.client;
  second.resource = browser.resource;
  const [firstPath, secondPath] = await Promise.all([browser.login(), second.login()]);

  const results = await Promise.all([browser.exchange(firstPath), second.exchange(secondPath)]);

  assert.deepEqual(
    results.map(({ status }) => status),
    [200, 200],
  );
  const client = await onlyClient(hub);
  assert.deepEqual(client.mcpToolGroupIds, [id]);
  const audit = (await hub.readLogs('audit')).filter(({ event }) => event === 'client_admitted');
  const logs = hub.events.filter(({ event }) => event === 'client_admitted');
  assert.equal(audit.length, 1);
  assert.equal(logs.length, 1);
  assert.equal(audit[0].resourceId, client.id);
  for (const entry of [audit[0].details, logs[0]]) {
    assert.deepEqual([entry.mcp, entry.mcpToolGroupId, entry.mcpToolGroup], [null, id, 'team']);
    assert.deepEqual([entry.clientId, entry.redirectUris], [browser.client, [browser.uri]]);
  }
});

test('remembered app keeps direct limits and other groups on repeated Allow', async (t) => {
  const { hub, browser, id } = await setup(t);
  const address = browser.resource;
  browser.resource = `https://${hub.files.hostname}/mcp`;
  await connect(browser);
  const client = await onlyClient(hub);
  const write = await hub.toolId(hub.files.id, 'write');
  const access = [{ mcpId: hub.files.id, toolIds: [write], includeFutureTools: false }];
  const other = await hub.owner('POST', groups, { body: { name: 'other', access: [{ mcpId: hub.db.id }] } });
  await change(hub, `${clients}/${client.id}`, { access, mcpToolGroupIds: [other.body.id] });

  browser.resource = address;
  assert.equal((await browser.register()).status, 201);
  await connect(browser);
  const added = await onlyClient(hub);
  assert.deepEqual(added.access, access);
  assert.deepEqual(added.mcpToolGroupIds.toSorted(), [id, other.body.id].sort());

  await connect(browser);
  assert.deepEqual(await onlyClient(hub), added);
});

test('removal denies the old token until a fresh Allow restores the group', async (t) => {
  const { hub, browser, id } = await setup(t);
  const { access_token: token } = await connect(browser);
  const client = await onlyClient(hub);
  await change(hub, `${clients}/${client.id}`, { mcpToolGroupIds: [] });

  assert.equal((await hub.mcp(host, token, 'tools/list')).status, 403);
  assert.deepEqual((await onlyClient(hub)).mcpToolGroupIds, []);
  await connect(browser);
  assert.deepEqual((await onlyClient(hub)).mcpToolGroupIds, [id]);
});

test('blocked remembered client gains neither a group nor a registration', async (t) => {
  const { hub, browser } = await setup(t);
  await hub.tokens.issue(hub.files.hostname);
  const client = await onlyClient(hub);
  await change(hub, `${clients}/${client.id}`, { status: 'revoked' });
  await browser.register(client.redirectUris[0]);
  const path = await browser.login();

  assert.match(await (await browser.visit(path)).text(), /This client is blocked/);
  assert.equal((await browser.decide(path)).status, 403);
  const saved = await onlyClient(hub);
  assert.deepEqual([saved.status, saved.mcpToolGroupIds], ['revoked', []]);
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());
  assert.equal(
    await database
      .selectFrom('credential_clients')
      .selectAll()
      .where('client_id', '=', browser.client)
      .executeTakeFirst(),
    undefined,
  );
});

test('member consent preserves inherited limits and tokens cannot cross addresses', async (t) => {
  const { hub, browser } = await setup(t);
  const group = await connect(browser);
  browser.resource = `https://${hub.files.hostname}/mcp`;
  const path = await browser.login();
  const html = await (await browser.visit(path)).text();
  assert.match(html, />read</);
  assert.doesNotMatch(html, />write</);

  const member = await browser.exchange(path);
  assert.deepEqual(toolNames(await hub.mcp(hub.files.hostname, member.access_token, 'tools/list')), ['read']);
  assert.deepEqual((await onlyClient(hub)).access, []);
  assert.equal((await hub.mcp(hub.files.hostname, group.access_token, 'tools/list')).status, 401);
  assert.equal((await hub.mcp(host, member.access_token, 'tools/list')).status, 401);

  const other = await hub.owner('POST', groups, { body: { name: 'other', access: [{ mcpId: hub.files.id }] } });
  await enable(t, hub, other.body.id, 'mcp-other.example.com');
  assert.equal((await hub.mcp('mcp-other.example.com', group.access_token, 'tools/list')).status, 401);
});

test('empty group refuses owner Allow without saving a client or login', async (t) => {
  const { hub, browser, id } = await setup(t);
  await change(hub, `${groups}/${id}`, { access: [] });

  const response = await browser.decide(await browser.login());

  assert.equal(response.status, 403);
  assert.match(await response.text(), /group has no saved tools/);
  assert.deepEqual((await hub.owner('GET', clients)).body.items, []);
  assert.equal(await hasStoredLogin(hub, 'user_owner', browser.client), false);
});

test('listed client uses only the intersection and stores no group membership', async (t) => {
  const { hub, browser, id, read } = await setup(t);
  await change(hub, `${groups}/${id}`, { access: [{ mcpId: hub.files.id }] });
  const access = [{ mcpId: hub.files.id, toolIds: [read] }, { mcpId: hub.db.id }];
  assert.equal((await hub.owner('POST', '/api/v1/users', { body: { email: person.email, access } })).status, 201);
  hub.workos.state.user = { ...person };
  const path = await browser.login();
  const html = await (await browser.visit(path)).text();
  assert.match(html, />docs_read</);
  assert.doesNotMatch(html, /docs_write|db_query|follows later changes/);

  const tokens = await browser.exchange(path);
  assert.deepEqual(toolNames(await hub.mcp(host, tokens.access_token, 'tools/list')), ['docs_read']);
  const denied = await hub.mcp(host, tokens.access_token, 'tools/call', { name: 'docs_write', arguments: {} });
  assert.equal(denied.body.error.code, -32602);
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());
  assert.deepEqual(await database.selectFrom('credential_mcp_tool_groups').selectAll().execute(), []);
  assert.deepEqual(await database.selectFrom('credential_tools').selectAll().execute(), []);
  assert.equal((await onlyClient(hub)).requestedMcpId, null);
});

test('listed person without group tools can log in but gets 403', async (t) => {
  const { hub, browser } = await setup(t);
  const access = [{ mcpId: hub.db.id }];
  assert.equal((await hub.owner('POST', '/api/v1/users', { body: { email: person.email, access } })).status, 201);
  hub.workos.state.user = { ...person };
  const path = await browser.login();

  assert.match(await (await browser.visit(path)).text(), /has not given this user tools/);
  const tokens = await browser.exchange(path);
  assert.equal(tokens.status, 200);
  assert.equal((await hub.mcp(host, tokens.access_token, 'tools/list')).status, 403);
});

test('unlisted login leaves no client, grant or provider login', async (t) => {
  const { hub, browser } = await setup(t);
  hub.workos.state.user = { ...person };

  const response = await browser.visit(await browser.login());

  assert.equal(response.status, 403);
  assert.deepEqual((await hub.owner('GET', clients)).body.items, []);
  assert.equal(await hasStoredLogin(hub, person.id, browser.client), false);
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());
  assert.deepEqual(
    await database.selectFrom('oauth_records').select('model').where('model', '=', 'Grant').execute(),
    [],
  );
});

test('group refresh works until disabling the link denies login, refresh and calls', async (t) => {
  const { hub, browser, id } = await setup(t);
  const first = await connect(browser);
  const renewed = await browser.refresh(first.refresh_token);
  assert.equal(renewed.status, 200);
  assert.equal((await hub.mcp(host, renewed.access_token, 'tools/list')).status, 200);

  await change(hub, `${groups}/${id}`, { link: { enabled: false } });

  assert.equal((await browser.refresh(renewed.refresh_token)).error, 'invalid_target');
  assert.equal((await hub.mcp(host, renewed.access_token, 'tools/list')).status, 404);
  const refused = await browser.authorize(browser.resource);
  assert.match(refused.headers.get('location') ?? (await refused.text()), /invalid_target/);
});

test('offline saved tools remain on consent but hidden members are omitted', async (t) => {
  const { hub, browser, id, read } = await setup(t);
  const access = [{ mcpId: hub.files.id, toolIds: [read] }, { mcpId: hub.db.id }];
  await change(hub, `${groups}/${id}`, { access });
  await change(hub, `/api/v1/mcps/${hub.db.id}`, { exposed: false });
  hub.relay.report([{ ...online('files', []), status: 'offline' }, online('db', ['query'])]);
  await waitFor(async () => (await hub.owner('GET', `/api/v1/mcps/${hub.files.id}`)).body.status === 'offline');

  const path = await browser.login();
  const html = await (await browser.visit(path)).text();

  assert.match(html, />docs_read</);
  assert.doesNotMatch(html, /db_query/);
  assert.equal((await browser.exchange(path)).status, 200);
});

test('group-first listed client disconnect ends its access and refresh token', async (t) => {
  const { hub, browser, id } = await setup(t);
  const body = { email: person.email, mcpToolGroupIds: [id] };
  assert.equal((await hub.owner('POST', '/api/v1/users', { body })).status, 201);
  hub.workos.state.user = { ...person };
  hub.workos.state.users.push(hub.workos.state.user);
  hub.workos.state.authTime = Math.floor(Date.now() / 1000);
  const session = (await hub.logIn()).cookies.find(({ name }) => name === '__Host-hub_session');
  assert.ok(session);
  const headers = { cookie: `${session.name}=${encodeURIComponent(session.value)}`, origin: hub.url };
  const tokens = await connect(browser);
  assert.equal((await hub.mcp(host, tokens.access_token, 'tools/list')).status, 200);
  const client = await onlyClient(hub);

  const disconnected = await hub.visitor('DELETE', `/api/v1/me/clients/${client.id}`, { headers });

  assert.equal(disconnected.status, 204);
  assert.equal((await hub.mcp(host, tokens.access_token, 'tools/list')).status, 401);
  assert.equal((await browser.refresh(tokens.refresh_token)).error, 'invalid_grant');
});

test('pending and revoked clients cannot use an existing group token', async (t) => {
  const { hub, browser } = await setup(t);
  const { access_token: token } = await connect(browser);
  const client = await onlyClient(hub);
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());

  for (const status of ['pending', 'revoked'] as const) {
    await database.updateTable('credentials').set({ status }).where('id', '=', client.id).execute();

    assert.equal((await hub.mcp(host, token, 'tools/list')).status, 403);
    assert.equal((await onlyClient(hub)).status, status);
  }
});

test('group access rechecks relinking and disconnect after resolving the token', async (t) => {
  const { hub, browser } = await setup(t);
  const { access_token: token } = await connect(browser);
  const lookup = CredentialRepository.prototype.groupCallAccess;
  let disconnected = false;
  t.mock.method(
    CredentialRepository.prototype,
    'groupCallAccess',
    async function (this: CredentialRepository, ...args: Parameters<typeof lookup>): ReturnType<typeof lookup> {
      const access = await lookup.apply(this, args);
      assert.ok(access);

      return { ...access, requiresLink: !disconnected, disconnectedAt: disconnected ? new Date().toISOString() : null };
    },
  );

  assert.equal((await hub.mcp(host, token, 'tools/list')).status, 403);
  disconnected = true;
  assert.equal((await hub.mcp(host, token, 'tools/list')).status, 401);
});

test('group login preserves registration limits and refuses noncanonical resources', async (t) => {
  const { browser } = await setup(t);
  await connect(browser);

  for (const resource of [
    `https://${host}:443/mcp`,
    `https://${host}/mcp/`,
    `https://${host}/mcp?x=1`,
    `https://${host.toUpperCase()}/mcp`,
  ]) {
    const response = await browser.authorize(resource);
    assert.match(response.headers.get('location') ?? (await response.text()), /invalid_target/);
  }

  for (let index = 1; index < 20; index++) {
    assert.equal((await browser.register()).status, 201);
  }

  assert.equal((await browser.register()).status, 429);
});

test('clients approve preserves a group-first client with null requestedMcpId', async (t) => {
  const hub = await startCliHub(t);
  await hub.logIn();
  await hub.connectRelay('home', [online('files', ['read'])]);
  await hub.expose('files');
  const group = JSON.parse((await hub.cli('mcp-tool-groups create team --json')).stdout);
  assert.equal((await hub.cli('mcp-tool-groups allow team --mcp files --tool read')).code, 0);
  await enable(t, hub, group.id);
  await hub.tokens.issue(host);
  const [client] = JSON.parse((await hub.cli('clients list --json')).stdout);
  assert.equal(client.requestedMcpId, null);
  assert.equal((await hub.cli(`clients revoke ${client.id}`)).code, 0);

  const result = await hub.cli(`clients approve ${client.id} --json`);

  assert.equal(result.code, 0);
  const saved = JSON.parse(result.stdout);
  assert.deepEqual([saved.status, saved.access, saved.mcpToolGroupIds], ['active', [], [group.id]]);
});
