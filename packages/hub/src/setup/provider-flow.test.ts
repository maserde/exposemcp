import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { type ProviderCandidate, providerCandidate } from '@exposemcp/hub/integrations/active-login-provider.ts';
import { LocalIssuer } from '@exposemcp/hub/testing/local-oidc.ts';
import { Browser, locationOf, type OAuthTestHub } from '@exposemcp/hub/testing/oauth-browser.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import { changeLoginProvider } from './change-login-provider.ts';

/** Stops the actual listeners and opens the same database without setup or repair. */
async function change(hub: OAuthTestHub, candidate: ProviderCandidate): Promise<void> {
  await hub.restartAfter(async () => {
    const address = await changeLoginProvider(hub.paths, {
      readCandidate: async () => candidate,
      confirm: async () => '127.0.0.1',
      workosApi: hub.workos.api,
    });

    assert.equal(address, hub.url);
  });
}

/** Gives the local issuer the existing callback rather than replacing the Hub address. */
async function switchIssuer(t: TestContext, hub: OAuthTestHub): Promise<LocalIssuer> {
  const issuer = new LocalIssuer(t);
  await issuer.setup(hub.url);

  await change(hub, providerCandidate('oidc', issuer.settings));

  return issuer;
}

/** Starts a fresh console browser for each independent subject. */
async function consoleLogin(hub: OAuthTestHub, issuer: LocalIssuer): Promise<Response> {
  const browser = new Browser(hub);
  const target = locationOf(await browser.visit('/auth/login'));
  const callback = await issuer.authorize(target);

  return browser.visit(callback.href);
}

/** Persists a previously linked local entry with independent direct and group assignments. */
async function listPerson(hub: OAuthTestHub, mcpId: string): Promise<void> {
  const db = openDatabase(hub.paths.database);
  const timestamps = { created_at: '2020-01-01T00:00:00.000Z', updated_at: '2020-01-01T00:00:00.000Z' };
  try {
    await db
      .insertInto('roles')
      .values({ id: 'role', name: 'Support', ...timestamps })
      .execute();
    await db
      .insertInto('mcp_tool_groups')
      .values({ id: 'group', name: 'Team', ...timestamps })
      .execute();

    await db
      .insertInto('users')
      .values({
        id: 'listed',
        email: 'listed@example.com',
        login_user_id: 'old-person',
        role_id: 'role',
        name: 'Former name',
        picture_url: 'https://example.com/photo',
        ...timestamps,
      })
      .execute();
    await db.insertInto('user_mcps').values({ user_id: 'listed', mcp_id: mcpId, include_future_tools: 1 }).execute();
    await db.insertInto('user_mcp_tool_groups').values({ user_id: 'listed', mcp_tool_group_id: 'group' }).execute();
  } finally {
    await db.destroy();
  }
}

/** Checks persistent local assignments rather than accepting a successful redirect as proof. */
async function checkListedAccess(hub: OAuthTestHub, mcpId: string): Promise<void> {
  const db = openDatabase(hub.paths.database);
  try {
    const user = await db.selectFrom('users').selectAll().where('id', '=', 'listed').executeTakeFirstOrThrow();
    const direct = await db.selectFrom('user_mcps').selectAll().where('user_id', '=', 'listed').execute();
    const groups = await db.selectFrom('user_mcp_tool_groups').selectAll().where('user_id', '=', 'listed').execute();

    assert.equal(user.login_user_id, 'new-person');
    assert.equal(user.role_id, 'role');
    assert.deepEqual(
      direct.map((row) => row.mcp_id),
      [mcpId],
    );
    assert.deepEqual(
      groups.map((row) => row.mcp_tool_group_id),
      ['group'],
    );
  } finally {
    await db.destroy();
  }
}

test('WorkOS to OIDC, another issuer and back preserves only local assignments', async (t) => {
  const hub = await startTestHub(t);
  await hub.connectRelay('office', [online('files', ['read'])]);
  const files = await hub.expose('files');
  await listPerson(hub, files.id);
  assert.equal((await hub.logIn()).status, 302);

  const first = await switchIssuer(t, hub);

  assert.equal((await consoleLogin(hub, first)).status, 302);

  first.subject = 'second-owner';
  assert.equal((await consoleLogin(hub, first)).status, 403);

  first.email = 'listed@example.com';
  first.subject = 'new-person';
  assert.equal((await consoleLogin(hub, first)).status, 302);

  first.subject = 'duplicate-person';
  assert.equal((await consoleLogin(hub, first)).status, 403);
  await checkListedAccess(hub, files.id);

  const second = await switchIssuer(t, hub);
  second.email = 'stranger@example.com';

  assert.equal((await consoleLogin(hub, second)).status, 403);

  second.subject = 'another-owner';
  second.email = 'owner@example.com';
  assert.equal((await consoleLogin(hub, second)).status, 302);

  await change(hub, providerCandidate('workos', hub.workos.settings));

  assert.equal((await hub.logIn()).status, 302);
});

for (const email of ['owner@example.com', 'listed@example.com']) {
  test(`unverified ${email} cannot claim a reset account`, async (t) => {
    const hub = await startTestHub(t);
    await hub.connectRelay('office', [online('files', [])]);
    await listPerson(hub, (await hub.expose('files')).id);
    const issuer = await switchIssuer(t, hub);
    issuer.email = email;
    issuer.verified = false;

    const result = await consoleLogin(hub, issuer);

    assert.equal(result.status, 403);

    issuer.subject = 'verified-person';
    issuer.verified = true;
    assert.equal((await consoleLogin(hub, issuer)).status, 302);
  });
}

/** Registers a fresh app with the same redirect and completes upstream login and consent. */
async function registerAgain(hub: OAuthTestHub, issuer: LocalIssuer): Promise<string> {
  const browser = new Browser(hub);
  assert.equal((await browser.register()).status, 201);

  const interaction = locationOf(await browser.authorize());
  const target = locationOf(await browser.visit(interaction));
  const callback = await issuer.authorize(target);
  const consent = locationOf(await browser.visit(callback.href));
  const tokens = await browser.exchange(consent);

  assert.equal(tokens.status, 200);

  return tokens.access_token;
}

/** Approves the pending registration and remembers the redirect for later registrations. */
async function approve(hub: OAuthTestHub, mcpId: string): Promise<void> {
  const { items } = (await hub.owner('GET', '/api/v1/clients?status=pending')).body;
  assert.equal(items.length, 1);

  const body = { status: 'active', rememberApp: true, access: [{ mcpId }] };
  const result = await hub.owner('PATCH', `/api/v1/clients/${items[0].id}`, { body });

  assert.equal(result.status, 200);
  assert.equal(result.body.rememberApp, true);
}

test('old cookies, access and refresh tokens stop working; API keys survive and the owner must approve again', async (t) => {
  const hub = await startTestHub(t);
  await hub.connectRelay('office', [online('files', ['read'])]);
  const files = await hub.expose('files');

  const body = {
    name: 'script',
    access: [{ mcpId: files.id }],
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  };

  const { key } = (await hub.owner('POST', '/api/v1/api-keys', { body })).body;

  const login = await hub.logIn();
  const cookie = login.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ');
  const session = () => hub.visitor('GET', '/api/v1/session', { headers: { cookie } });
  assert.equal((await session()).status, 200);

  const browser = new Browser(hub);
  await browser.register();
  const tokens = await browser.exchange(await browser.login());

  const list = (token: string) => hub.mcp(files.hostname, token, 'tools/list');
  assert.equal((await list(tokens.access_token)).status, 403);
  await approve(hub, files.id);
  assert.equal((await list(tokens.access_token)).status, 200);

  const issuer = await switchIssuer(t, hub);

  assert.equal((await session()).status, 401);
  assert.equal((await list(tokens.access_token)).status, 401);

  const refresh = await browser.refresh(tokens.refresh_token);
  assert.ok(refresh.status === 401 || refresh.error === 'invalid_grant');
  assert.equal(await hub.hub.oauth.options.records.adapter('Client').find(browser.client), undefined);
  await waitFor(async () => (await list(key)).status === 200);

  assert.equal((await consoleLogin(hub, issuer)).status, 302);
  const fresh = await registerAgain(hub, issuer);

  assert.equal((await list(fresh)).body.code, 'client_not_approved');
  await approve(hub, files.id);
  assert.equal((await list(fresh)).status, 200);
});

for (const subject of ['user_owner', 'old-person']) {
  test(`reused subject ${subject} receives neither console nor remembered client access`, async (t) => {
    const hub = await startTestHub(t);
    await hub.connectRelay('office', [online('files', ['read'])]);
    const files = await hub.expose('files');
    await hub.logIn();

    hub.workos.state.user = {
      id: subject,
      email: subject === 'user_owner' ? 'owner@example.com' : 'listed@example.com',
      email_verified: true,
    };

    const browser = new Browser(hub);
    await browser.register();
    const previous = await browser.exchange(await browser.login());

    const list = (token: string) => hub.mcp(files.hostname, token, 'tools/list');
    assert.equal((await list(previous.access_token)).status, 403);
    await approve(hub, files.id);
    assert.equal((await list(previous.access_token)).status, 200);
    await listPerson(hub, files.id);

    const issuer = await switchIssuer(t, hub);
    issuer.subject = subject;
    issuer.email = 'somebody-else@example.com';

    assert.equal((await consoleLogin(hub, issuer)).status, 403);
    const token = await registerAgain(hub, issuer);

    assert.equal((await list(token)).body.code, 'client_not_approved');
  });
}
