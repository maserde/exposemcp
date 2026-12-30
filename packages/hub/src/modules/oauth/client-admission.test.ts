import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { CredentialRepository } from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import { Browser, type OAuthTestHub } from '@exposemcp/hub/testing/oauth-browser.ts';
import { startAccessHub, toolNames } from '@exposemcp/hub/testing/start-access-hub.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import { consentPage } from './oauth-pages.ts';

const person = { id: 'reader', email: 'Reader@example.com', email_verified: true };

/** Checks that a refused interaction cannot be resumed or exchanged. */
async function assertEnded(browser: Browser, path: string): Promise<void> {
  const database = openDatabase(browser.hub.paths.database);

  try {
    const records = await database
      .selectFrom('oauth_records')
      .select('model')
      .where('model', 'in', ['Grant', 'PendingLogin', 'AuthorizationCode', 'RefreshToken', 'AccessToken'])
      .execute();
    const logins = await database.selectFrom('oauth_logins').select('user_id').execute();
    const clients = await database.selectFrom('credentials').select('id').execute();

    assert.deepEqual(records, []);
    assert.deepEqual(logins, []);
    assert.deepEqual(clients, []);
    assert.equal((await browser.decide(path)).status, 400);
    assert.equal((await browser.visit(path.replace(/\/consent$/, ''))).status, 400);
  } finally {
    await database.destroy();
  }
}

/** Starts a provider login for a new registration. */
async function registration(hub: OAuthTestHub): Promise<Browser> {
  const browser = new Browser(hub);
  assert.equal((await browser.register()).status, 201);

  return browser;
}

test('unlisted login escapes the email, warns once without it and leaves no grant or client', async (t) => {
  const hub = await startAccessHub(t);
  hub.workos.state.user = { ...person, email: 'a&b@example.com' };
  const browser = await registration(hub);
  const path = await browser.login();

  const refusal = await browser.visit(path);
  const html = await refusal.text();

  assert.equal(refusal.status, 403);
  assert.match(html, /<!--email_off-->a&amp;b@example.com<!--\/email_off-->/i);
  assert.match(html, /owner of the Hub must add this email to the users list/);
  assert.doesNotMatch(html, /<form/);
  await assertEnded(browser, path);

  const warnings = hub.events.filter(({ event }) => event === 'client_connection_refused');
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0]?.requestId);
  assert.deepEqual([warnings[0]?.level, warnings[0]?.clientId, warnings[0]?.mcp], [40, browser.client, 'files']);
  assert.doesNotMatch(JSON.stringify(warnings), /example.com/i);
});

test('a mixed-case saved owner email requires a first Hub login', async (t) => {
  const hub = await startTestHub(t);
  const settings = hub.hub.oauth.options.hubSettings;
  const saved = await settings.find();
  assert.ok(saved);
  t.mock.method(settings, 'find', async () => ({ ...saved, ownerEmail: 'OWNER@Example.COM' }));

  await hub.connectRelay('home', [online('files', ['read'])]);
  await hub.expose('files');
  const browser = await registration(hub);
  const path = await browser.login();

  const response = await browser.visit(path);

  assert.equal(response.status, 403);
  assert.match(await response.text(), /owner must log in to the Hub once first/);
  await assertEnded(browser, path);
});

test('a refused person can connect after being listed with a verified lowercase address', async (t) => {
  const hub = await startAccessHub(t);
  hub.workos.state.user = { ...person };
  const browser = await registration(hub);
  const path = await browser.login();
  assert.equal((await browser.decide(path)).status, 403);
  await assertEnded(browser, path);

  const body = { email: person.email.toLowerCase(), mcpIds: [hub.files.id] };
  assert.equal((await hub.owner('POST', '/api/v1/users', { body })).status, 201);
  const result = await browser.exchange(await browser.login());

  assert.equal(result.status, 200);
  assert.deepEqual(toolNames(await hub.mcp(hub.files.hostname, result.access_token, 'tools/list')), ['read', 'write']);
});

test('an unverified email cannot claim an unlinked entry', async (t) => {
  const hub = await startAccessHub(t);
  const body = { email: person.email, mcpIds: [hub.files.id] };
  assert.equal((await hub.owner('POST', '/api/v1/users', { body })).status, 201);
  hub.workos.state.user = { ...person, email_verified: false };
  const browser = await registration(hub);
  const path = await browser.login();

  const response = await browser.visit(path);

  assert.equal(response.status, 403);
  await assertEnded(browser, path);
});

test('removal between consent and Allow ends the interaction without a grant', async (t) => {
  const hub = await startAccessHub(t);
  const body = { email: person.email, mcpIds: [hub.files.id] };
  const created = await hub.owner('POST', '/api/v1/users', { body });
  hub.workos.state.user = { ...person };
  const browser = await registration(hub);
  const path = await browser.login();
  assert.equal((await browser.visit(path)).status, 200);

  assert.equal((await hub.owner('DELETE', `/api/v1/users/${created.body.id}`)).status, 204);
  const refused = await browser.decide(path);

  assert.equal(refused.status, 403);
  assert.match(await refused.text(), /users list/);
  await assertEnded(browser, path);
});

test('two independent Allow requests for one owner registration create one active client before first use', async (t) => {
  const hub = await startAccessHub(t);
  const first = await registration(hub);
  const second = new Browser(hub);
  second.client = first.client;
  const paths = await Promise.all([first.login(), second.login()]);
  assert.deepEqual((await hub.owner('GET', '/api/v1/clients')).body.items, []);

  const results = await Promise.all([first.decide(paths[0]), second.decide(paths[1])]);

  assert.deepEqual(
    results.map(({ status }) => status),
    [303, 303],
  );
  const clients = (await hub.owner('GET', '/api/v1/clients')).body.items;
  assert.equal(clients.length, 1);
  assert.deepEqual(
    [clients[0].status, clients[0].rememberApp, clients[0].access[0].toolIds.length],
    ['active', true, 2],
  );
  const admissions = hub.events.filter(({ event }) => event === 'client_admitted');
  assert.ok(admissions.some((entry) => entry.clientId === first.client && entry.redirectUris?.[0] === first.uri));

  const audit = (await hub.readLogs('audit')).filter(({ event }) => event === 'client_admitted');
  assert.equal(audit.length, 1);
  assert.deepEqual(
    [audit[0].resourceId, audit[0].details.clientId, audit[0].details.redirectUris],
    [clients[0].id, first.client, [first.uri]],
  );
});

test('a failed activation rolls back the registration and the OAuth grant', async (t) => {
  const hub = await startAccessHub(t);
  const browser = await registration(hub);
  const path = await browser.login();
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());
  t.mock.method(CredentialRepository.prototype, 'admit', async () => {
    throw Object.assign(new Error('Activation failed'), { code: 'FIXTURE_FAILURE' });
  });

  const response = await browser.decide(path);

  assert.equal(response.status, 500);
  assert.deepEqual(await database.selectFrom('credentials').select('id').execute(), []);
  assert.deepEqual(await database.selectFrom('oauth_logins').select('user_id').execute(), []);
  assert.deepEqual(
    await database.selectFrom('oauth_records').select('model').where('model', '=', 'Grant').execute(),
    [],
  );
  assert.ok(
    hub.events.some(
      ({ error }) =>
        error?.name === 'Error' && error.code === 'FIXTURE_FAILURE' && error.message === 'Activation failed',
    ),
  );
});

test('a removed MCP stays denied to the old token until the owner clicks Allow again', async (t) => {
  const hub = await startAccessHub(t);
  const { hostname } = hub.files;
  const token = await hub.tokens.issue(hostname);
  const [client] = (await hub.owner('GET', '/api/v1/clients')).body.items;
  const path = `/api/v1/clients/${client.id}`;
  assert.equal((await hub.owner('PATCH', path, { body: { access: [] } })).status, 200);

  const response = await hub.mcp(hostname, token, 'tools/list');

  assert.deepEqual([response.status, response.body.code], [403, 'access_denied']);
  assert.deepEqual((await hub.owner('GET', path)).body.access, []);

  const fresh = await hub.tokens.issue(hostname);

  assert.deepEqual(toolNames(await hub.mcp(hostname, fresh, 'tools/list')), ['read', 'write']);
});

test('new consent preserves a limited owner client and its future tool setting', async (t) => {
  const hub = await startAccessHub(t);
  await hub.tokens.issue(hub.files.hostname);
  const [client] = (await hub.owner('GET', '/api/v1/clients')).body.items;
  const path = `/api/v1/clients/${client.id}`;
  const read = await hub.toolId(hub.files.id, 'read');
  const access = [{ mcpId: hub.files.id, toolIds: [read], includeFutureTools: false }];
  assert.equal((await hub.owner('PATCH', path, { body: { access } })).status, 200);

  const token = await hub.tokens.issue(hub.files.hostname);

  assert.deepEqual(toolNames(await hub.mcp(hub.files.hostname, token, 'tools/list')), ['read']);
  assert.deepEqual((await hub.owner('GET', path)).body.access, access);
});

test('an unknown owner client gets a fresh login challenge without being recreated', async (t) => {
  const hub = await startAccessHub(t);
  const token = await hub.tokens.issue(hub.files.hostname);
  const [client] = (await hub.owner('GET', '/api/v1/clients')).body.items;
  assert.equal((await hub.owner('DELETE', `/api/v1/clients/${client.id}`)).status, 204);

  const response = await hub.mcp(hub.files.hostname, token, 'tools/list');

  assert.equal(response.status, 401);
  assert.match(String(response.headers['www-authenticate']), /invalid_token/);
  assert.deepEqual((await hub.owner('GET', '/api/v1/clients')).body.items, []);
});

test('a blocked remembered owner app cannot obtain a grant with a new registration', async (t) => {
  const hub = await startAccessHub(t);
  const original = await registration(hub);
  await original.exchange(await original.login());
  const [client] = (await hub.owner('GET', '/api/v1/clients')).body.items;
  const body = { status: 'revoked' };
  assert.equal((await hub.owner('PATCH', `/api/v1/clients/${client.id}`, { body })).status, 200);
  const second = await registration(hub);
  assert.notEqual(original.client, second.client);

  const response = await second.decide(await second.login());

  assert.equal(response.status, 403);
  assert.match(await response.text(), /client is blocked/);
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());
  assert.deepEqual(
    await database.selectFrom('oauth_logins').select('grant_id').where('client_id', '=', second.client).execute(),
    [],
  );
  assert.equal((await hub.owner('GET', '/api/v1/clients')).body.items.length, 1);
  assert.ok(hub.events.some(({ event, clientId }) => event === 'client_recognized' && clientId === second.client));
});

test('a different account with the saved owner email is not the owner', async (t) => {
  const hub = await startAccessHub(t);
  hub.workos.state.user = { ...person, email: 'owner@example.com' };
  const browser = await registration(hub);
  const path = await browser.login();

  const response = await browser.visit(path);

  assert.equal(response.status, 403);
  assert.match(await response.text(), /users list/);
  await assertEnded(browser, path);
});

test('a blocked original registration cannot receive another owner grant', async (t) => {
  const hub = await startAccessHub(t);
  const browser = await registration(hub);
  await browser.exchange(await browser.login());
  const [client] = (await hub.owner('GET', '/api/v1/clients')).body.items;
  const body = { status: 'revoked' };
  assert.equal((await hub.owner('PATCH', `/api/v1/clients/${client.id}`, { body })).status, 200);
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());
  const grants = database.selectFrom('oauth_logins').select('grant_id').where('client_id', '=', browser.client);
  const before = await grants.execute();

  const response = await browser.decide(await browser.login());

  assert.equal(response.status, 403);
  assert.match(await response.text(), /client is blocked/);
  assert.deepEqual(await grants.execute(), before);
  assert.equal((await hub.owner('GET', `/api/v1/clients/${client.id}`)).body.status, 'revoked');
});

test('loopback registrations remain separate even with identical redirects', async (t) => {
  const hub = await startAccessHub(t);
  const first = new Browser(hub);
  const second = new Browser(hub);
  const redirect = 'http://127.0.0.1:9011/callback';
  await first.register(redirect);
  await second.register(redirect);

  assert.equal((await first.exchange(await first.login())).status, 200);
  assert.equal((await second.exchange(await second.login())).status, 200);

  const clients = (await hub.owner('GET', '/api/v1/clients')).body.items;
  assert.deepEqual(
    clients.map((client: { rememberApp: boolean }) => client.rememberApp),
    [false, false],
  );
});

test('v1 accepts false but refuses true for a loopback redirect without changing the client', async (t) => {
  const hub = await startAccessHub(t);
  const browser = new Browser(hub);
  await browser.register('http://127.0.0.1:9011/callback');
  await browser.exchange(await browser.login());
  const [client] = (await hub.owner('GET', '/api/v1/clients')).body.items;
  const path = `/api/v1/clients/${client.id}`;

  const ignored = await hub.owner('PATCH', path, { body: { rememberApp: false } });
  const invalid = await hub.owner('PATCH', path, { body: { rememberApp: true } });

  assert.equal(client.rememberApp, false);
  assert.equal(ignored.status, 200);
  assert.deepEqual(ignored.body, client);
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.errors[0].field, 'rememberApp');
  assert.deepEqual((await hub.owner('GET', path)).body, client);
});

test('an MCP without known tools refuses Allow and removes the grant and pending login', async (t) => {
  const hub = await startTestHub(t);
  await hub.logIn();
  await hub.connectRelay('home', [online('files', [])]);
  await hub.expose('files');
  const browser = await registration(hub);
  const path = await browser.login();

  const response = await browser.decide(path);

  assert.equal(response.status, 403);
  assert.match(await response.text(), /no known tools yet.*when it is online/);
  assert.ok(hub.events.some(({ event, requestId }) => event === 'client_not_admitted' && requestId));
  await assertEnded(browser, path);
});

/** Opens the consent page after a provider login and returns its status and text. */
async function consentText(browser: Browser): Promise<{ status: number; html: string }> {
  const response = await browser.visit(await browser.login());

  return { status: response.status, html: await response.text() };
}

/** Reads every table that a registration, a link or a grant could change. */
async function savedAccessRows(hub: OAuthTestHub): Promise<string> {
  const database = openDatabase(hub.paths.database);

  try {
    const tables = [
      'credentials',
      'credential_clients',
      'credential_mcps',
      'credential_tools',
      'oauth_logins',
      'users',
    ] as const;
    const rows = await Promise.all(tables.map((table) => database.selectFrom(table).selectAll().execute()));

    return JSON.stringify(rows);
  } finally {
    await database.destroy();
  }
}

/** Limits the only client of the owner to the read tool of the files MCP. */
async function limitOwnerClientToRead(hub: Awaited<ReturnType<typeof startAccessHub>>): Promise<void> {
  const [client] = (await hub.owner('GET', '/api/v1/clients')).body.items;
  const read = await hub.toolId(hub.files.id, 'read');
  const access = [{ mcpId: hub.files.id, toolIds: [read], includeFutureTools: false }];

  assert.equal((await hub.owner('PATCH', `/api/v1/clients/${client.id}`, { body: { access } })).status, 200);
}

test('consent page of a new client of the owner lists all tools of the MCP and their number', async (t) => {
  const hub = await startAccessHub(t);
  const browser = await registration(hub);

  const { status, html } = await consentText(browser);

  assert.equal(status, 200);
  assert.match(html, /This client will get 2 tools of this MCP/);
  assert.match(html, /<li><!--email_off-->read<!--\/email_off--><\/li>/);
  assert.match(html, /<li><!--email_off-->write<!--\/email_off--><\/li>/);
  assert.ok(html.indexOf('Redirect:') < html.indexOf('<ul class="tools"'));
});

test('consent page of a client of the owner with limits lists only its tools', async (t) => {
  const hub = await startAccessHub(t);
  const browser = await registration(hub);
  await browser.exchange(await browser.login());
  await limitOwnerClientToRead(hub);

  const { html } = await consentText(browser);

  assert.match(html, /This client will get 1 tool of this MCP/);
  assert.match(html, /<li><!--email_off-->read<!--\/email_off--><\/li>/);
  assert.doesNotMatch(html, />write</);
});

test('consent page of a remembered app with a new registration lists its limited tools and writes nothing', async (t) => {
  const hub = await startAccessHub(t);
  const original = await registration(hub);
  await original.exchange(await original.login());
  await limitOwnerClientToRead(hub);
  const second = await registration(hub);
  const path = await second.login();
  const before = await savedAccessRows(hub);
  const recognized = hub.events.filter(({ event }) => event === 'client_recognized').length;

  const response = await second.visit(path);
  const html = await response.text();

  assert.notEqual(original.client, second.client);
  assert.equal(response.status, 200);
  assert.match(html, /This client will get 1 tool of this MCP/);
  assert.doesNotMatch(html, />write</);
  assert.equal(await savedAccessRows(hub), before);
  assert.equal(hub.events.filter(({ event }) => event === 'client_recognized').length, recognized);
  assert.equal(hub.events.filter(({ event }) => event === 'client_admitted').length, 1);
});

test('consent page of a blocked client of the owner says that it is blocked and lists no tools', async (t) => {
  const hub = await startAccessHub(t);
  const browser = await registration(hub);
  await browser.exchange(await browser.login());
  const [client] = (await hub.owner('GET', '/api/v1/clients')).body.items;
  const body = { status: 'revoked' };
  assert.equal((await hub.owner('PATCH', `/api/v1/clients/${client.id}`, { body })).status, 200);

  const { html } = await consentText(browser);

  assert.match(html, /This client is blocked\. Ask the owner of the Hub to unblock it\./);
  assert.doesNotMatch(html, /<ul class="tools"/);
});

test('consent page of a blocked client of a listed person says that it is blocked and lists no tools', async (t) => {
  const hub = await startAccessHub(t);
  hub.workos.state.user = { ...person };
  const read = await hub.toolId(hub.files.id, 'read');
  const access = [{ mcpId: hub.files.id, toolIds: [read] }];
  assert.equal((await hub.owner('POST', '/api/v1/users', { body: { email: person.email, access } })).status, 201);
  const browser = await registration(hub);
  const result = await browser.exchange(await browser.login());
  await hub.mcp(hub.files.hostname, result.access_token, 'tools/list');
  const client = (await hub.owner('GET', '/api/v1/clients')).body.items.find(
    ({ userId }: { userId: string }) => userId === person.id,
  );
  assert.equal((await hub.owner('PATCH', `/api/v1/clients/${client.id}`, { body: { status: 'revoked' } })).status, 200);

  const { html } = await consentText(browser);

  assert.match(html, /This client is blocked\. Ask the owner of the Hub to unblock it\./);
  assert.doesNotMatch(html, /<ul class="tools"/);
});

test('consent page of a listed person lists the direct tools of this MCP only', async (t) => {
  const hub = await startAccessHub(t);
  hub.workos.state.user = { ...person };
  const read = await hub.toolId(hub.files.id, 'read');
  const query = await hub.toolId(hub.db.id, 'query');
  const access = [
    { mcpId: hub.files.id, toolIds: [read] },
    { mcpId: hub.db.id, toolIds: [query] },
  ];
  assert.equal((await hub.owner('POST', '/api/v1/users', { body: { email: person.email, access } })).status, 201);
  const browser = await registration(hub);

  const { html } = await consentText(browser);

  assert.match(html, /This client will get 1 tool of this MCP/);
  assert.match(html, /<li><!--email_off-->read<!--\/email_off--><\/li>/);
  assert.doesNotMatch(html, />(write|query)</);
});

test('consent page of a listed person lists tools that come only through an MCP tool group', async (t) => {
  const hub = await startAccessHub(t);
  hub.workos.state.user = { ...person };
  const write = await hub.toolId(hub.files.id, 'write');
  const group = await hub.owner('POST', '/api/v1/mcp-tool-groups', {
    body: { name: 'writers', access: [{ mcpId: hub.files.id, toolIds: [write] }] },
  });
  assert.equal(group.status, 201);
  const body = { email: person.email, mcpToolGroupIds: [group.body.id] };
  assert.equal((await hub.owner('POST', '/api/v1/users', { body })).status, 201);
  const browser = await registration(hub);

  const { html } = await consentText(browser);

  assert.match(html, /This client will get 1 tool of this MCP/);
  assert.match(html, /<li><!--email_off-->write<!--\/email_off--><\/li>/);
  assert.doesNotMatch(html, />read</);
});

test('consent page of a listed person without tools of this MCP says that the owner gave none', async (t) => {
  const hub = await startAccessHub(t);
  hub.workos.state.user = { ...person };
  const query = await hub.toolId(hub.db.id, 'query');
  const access = [{ mcpId: hub.db.id, toolIds: [query] }];
  assert.equal((await hub.owner('POST', '/api/v1/users', { body: { email: person.email, access } })).status, 201);
  const browser = await registration(hub);

  const { status, html } = await consentText(browser);

  assert.equal(status, 200);
  assert.match(html, /The owner of the Hub has not given this user tools of this MCP\./);
  assert.doesNotMatch(html, /<ul class="tools"/);
});

test('consent page escapes a tool name that contains a script', () => {
  const name = '<script>alert(1)</script>';

  const { html } = consentPage({
    email: 'owner@example.com',
    clientName: 'Example',
    clientId: 'client',
    redirect: 'https://app.example.com/callback',
    mcp: 'files',
    resource: 'https://files.example.com/mcp',
    tools: { names: [name, 'read'], emptyMessage: 'No tools.' },
  });

  assert.ok(html.includes('<li><!--email_off-->&lt;script&gt;alert(1)&lt;/script&gt;<!--/email_off--></li>'));
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /This client will get 2 tools of this MCP/);
});

test('consent page keeps a long list of tools in a scrollable box and does not change the content security policy', () => {
  const names = Array.from({ length: 100 }, (_, index) => `tool_${index}`);

  const { html, headers } = consentPage({
    email: 'owner@example.com',
    clientName: 'Example',
    clientId: 'client',
    redirect: 'https://app.example.com/callback',
    mcp: 'files',
    resource: 'https://files.example.com/mcp',
    tools: { names, emptyMessage: 'No tools.' },
  });

  assert.match(html, /This client will get 100 tools of this MCP/);
  assert.match(html, /\.tools \{[^}]*max-height: 12rem;[^}]*overflow-y: auto;/);
  assert.ok(html.indexOf('</ul>') < html.indexOf('<form'));
  assert.match(
    headers['Content-Security-Policy']!,
    /^default-src 'none'; style-src 'nonce-[\w-]+'; frame-ancestors 'none'; base-uri 'none'$/,
  );
});
