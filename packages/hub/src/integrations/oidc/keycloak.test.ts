import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { KeycloakBrowser } from '@exposemcp/hub/testing/keycloak-browser.ts';
import { type ClientFault, KeycloakRealm } from '@exposemcp/hub/testing/keycloak-realm.ts';
import { Browser, locationOf, type OAuthTestHub } from '@exposemcp/hub/testing/oauth-browser.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';

const options = { skip: !process.env.TEST_KEYCLOAK_URL };

const listedEmail = 'listed@example.com';

const tenMinutesMs = 600_000;

interface Fixture {
  hub: OAuthTestHub;
  browser: Browser;
  provider: KeycloakBrowser;
  realm: KeycloakRealm;
}

/** Uses the actual setup path with the listener's assigned port. */
async function setup(t: TestContext, email?: string, verified: boolean = true, fault?: ClientFault): Promise<Fixture> {
  const realm = new KeycloakRealm(email);
  const hub = await startTestHub(t, { setupInput: (url) => realm.setup(t, url, verified, fault) });

  return { hub, browser: new Browser(hub), provider: new KeycloakBrowser(hub.url), realm };
}

/** Returns the callback response so refusal and success use the same browser steps. */
async function login({ browser, provider, realm }: Fixture, path: string = '/auth/login'): Promise<Response> {
  const target = locationOf(await browser.visit(path));
  const callback = await provider.follow(target, realm);

  return browser.visit(callback.href);
}

/** Establishes normal SSO without exchanging an offline code and verifies silent reuse. */
async function seedSession({ browser, provider, realm }: Fixture): Promise<void> {
  const target = new URL(locationOf(await browser.visit('/auth/login')));
  target.searchParams.set('scope', 'openid email profile');
  target.searchParams.delete('max_age');
  target.searchParams.delete('prompt');

  await provider.follow(target.href, realm);
  await provider.follow(target.href, realm);

  assert.equal(provider.forms, 1);
  assert.ok((await realm.sessionIds(false)).length);
}

/** Ages only the isolated Hub's provider check, leaving token and cookie clocks untouched. */
async function due(hub: OAuthTestHub): Promise<void> {
  const database = openDatabase(hub.paths.database);
  try {
    const checkedAt = new Date(Date.now() - tenMinutesMs).toISOString();
    const result = await database.updateTable('console_sessions').set({ checked_at: checkedAt }).executeTakeFirst();

    assert.equal(result.numUpdatedRows, 1n);
  } finally {
    await database.destroy();
  }
}

/** Exposes a real test Relay tool for the client or listed person. */
async function exposeFiles(hub: OAuthTestHub): Promise<string> {
  await hub.connectRelay('office', [online('files', ['read'])]);
  const files = await hub.expose('files');

  return files.id;
}

interface ClientTokens {
  access_token: string;
  refresh_token: string;
}

/** Completes the Hub's consent and authorization code exchange with a real upstream login. */
async function authorizeClient(fixture: Fixture): Promise<ClientTokens> {
  const { browser, hub } = fixture;
  await exposeFiles(hub);
  await browser.register();

  const interaction = locationOf(await browser.authorize());
  const consent = locationOf(await login(fixture, interaction));
  assert.match(consent, /\/consent$/);
  assert.equal((await browser.visit(consent)).status, 200);

  const tokens = await browser.exchange(consent);
  assert.equal(tokens.status, 200);
  assert.ok(tokens.access_token && tokens.refresh_token);

  return tokens;
}

/** Gets the actual link returned when the owner adds this user. */
async function listPerson({ hub, realm }: Fixture): Promise<string> {
  const files = await exposeFiles(hub);
  const body = { email: realm.email, mcpIds: [files] };

  const created = await hub.owner('POST', '/api/v1/users', { body });

  assert.equal(created.status, 201);
  assert.deepEqual(created.body.invitation, { status: 'link_only', loginUrl: `${hub.url}/auth/login` });

  return created.body.invitation.loginUrl;
}

test('setup accepts real Keycloak metadata and credentials', options, async (t) => {
  const { browser } = await setup(t);

  const target = new URL(locationOf(await browser.visit('/auth/login')));

  assert.equal(target.origin, new URL(process.env.TEST_KEYCLOAK_URL!).origin);
  assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
});

test('setup names the wrong client secret', options, async (t) => {
  await assert.rejects(setup(t, undefined, true, 'wrong secret'), /client secret/i);
});

test('setup explains a disabled standard flow', options, async (t) => {
  await assert.rejects(setup(t, undefined, true, 'standard flow disabled'), /standard flow|authorization code flow/i);
});

test('the owner signs in again despite SSO and gets a recent auth_time', options, async (t) => {
  const fixture = await setup(t);
  const { browser, provider, realm } = fixture;
  await seedSession(fixture);

  const started = Math.floor(Date.now() / 1000) * 1000;
  const response = await login(fixture);

  assert.equal(locationOf(response), '/');
  assert.equal(provider.forms, 2);

  const session = await browser.visit('/api/v1/session');
  assert.equal(session.status, 200);

  const identity = await session.json();
  assert.equal(identity.role, 'owner');
  assert.equal(identity.userId, realm.userId);
  assert.ok(Date.parse(identity.authenticatedAt) >= started);
});

test('the ten-minute console check renews offline after the SSO session ends', options, async (t) => {
  const fixture = await setup(t);
  const { browser, hub, realm } = fixture;
  await seedSession(fixture);
  assert.equal((await login(fixture)).status, 302);

  await realm.endSessions(false);
  assert.ok((await realm.sessionIds(true)).length);

  await due(hub);
  const session = await browser.visit('/api/v1/session');

  assert.equal(session.status, 200);
  assert.ok(hub.events.some(({ event }) => event === 'oidc_renewed'));
});

test('MCP consent allows a tool call and Hub token renewal', options, async (t) => {
  const fixture = await setup(t);
  const { hub, browser } = fixture;
  assert.equal((await login(fixture)).status, 302);
  assert.equal((await hub.owner('PUT', '/api/v1/auto-approval', { body: {} })).status, 200);

  const tokens = await authorizeClient(fixture);

  const call = await hub.mcp('mcp-files.example.com', tokens.access_token, 'tools/call', {
    name: 'read',
    arguments: {},
  });

  assert.equal(call.status, 200);
  assert.equal(call.body.result.content[0].text, 'ran read');

  const renewed = await browser.refresh(tokens.refresh_token);

  assert.equal(renewed.status, 200);
  assert.ok(renewed.access_token);
  assert.ok(hub.events.some(({ event }) => event === 'oidc_renewed'));
});

for (const reason of ['disabled', 'deleted', 'offline session ended'] as const) {
  test(`${reason}: the next console and MCP checks both refuse access`, options, async (t) => {
    const fixture = await setup(t);
    const { browser, hub, realm } = fixture;
    assert.equal((await login(fixture)).status, 302);

    const tokens = await authorizeClient(fixture);
    assert.ok((await realm.sessionIds(true)).length);

    await realm.revoke(reason);
    await due(hub);

    assert.equal((await browser.visit('/api/v1/session')).status, 401);
    assert.equal((await browser.refresh(tokens.refresh_token)).error, 'invalid_grant');
  });
}

test('logout returns to the Hub, ends SSO and shows the password form again', options, async (t) => {
  const fixture = await setup(t);
  const { browser, hub, provider, realm } = fixture;
  await seedSession(fixture);
  assert.equal((await login(fixture)).status, 302);
  assert.ok((await realm.sessionIds(false)).length);

  const logout = await browser.visit('/api/v1/session', { method: 'DELETE', headers: { origin: hub.url } });
  const destination = await provider.follow((await logout.json()).logoutUrl);

  assert.equal(destination.href, `${hub.url}/`);
  assert.deepEqual(await realm.sessionIds(false), []);
  assert.equal((await browser.visit('/api/v1/session')).status, 401);

  assert.equal((await login(fixture)).status, 302);
  assert.equal(provider.forms, 3);
});

test('an unverified listed email cannot open a console session', options, async (t) => {
  const fixture = await setup(t, listedEmail, false);
  const link = await listPerson(fixture);

  const response = await login(fixture, link);

  assert.equal(response.status, 403);
  assert.equal((await fixture.browser.visit('/api/v1/session')).status, 401);
});

test('a verified listed person signs in with the link_only address', options, async (t) => {
  const fixture = await setup(t, listedEmail);
  const link = await listPerson(fixture);

  const response = await login(fixture, link);

  assert.equal(locationOf(response), '/');

  const session = await fixture.browser.visit('/api/v1/session');
  assert.equal(session.status, 200);

  const identity = await session.json();
  assert.equal(identity.role, 'user');
  assert.equal(identity.userId, fixture.realm.userId);
});
