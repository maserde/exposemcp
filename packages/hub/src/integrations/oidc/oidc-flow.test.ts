import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { LocalIssuer } from '@exposemcp/hub/testing/local-oidc.ts';
import { Browser, locationOf, type OAuthTestHub } from '@exposemcp/hub/testing/oauth-browser.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';

interface Fixture {
  issuer: LocalIssuer;
  hub: OAuthTestHub;
  browser: Browser;
}

/** Uses real Hub setup and one isolated provider per test. */
async function setup(t: TestContext, name: 'keycloak' | 'oidc' = 'oidc'): Promise<Fixture> {
  const issuer = new LocalIssuer(t);
  const hub = await startTestHub(t, { setupInput: (url) => issuer.setup(url, name) });

  return { issuer, hub, browser: new Browser(hub) };
}

/** Keeps the callback editable for response validation tests. */
async function callback({ issuer, browser }: Fixture): Promise<URL> {
  const target = locationOf(await browser.visit('/auth/login'));

  return issuer.authorize(target);
}

/** Completes one console sign-in from the same browser. */
async function login(fixture: Fixture): Promise<Response> {
  return fixture.browser.visit((await callback(fixture)).href);
}

/** Makes the selected test database due for renewal without waiting ten minutes. */
async function due(hub: OAuthTestHub): Promise<void> {
  const db = openDatabase(hub.paths.database);
  try {
    await db.updateTable('console_sessions').set({ checked_at: '2020-01-01T00:00:00.000Z' }).execute();
  } finally {
    await db.destroy();
  }
}

for (const name of ['oidc', 'keycloak'] as const) {
  test(`${name} console login uses PKCE, fresh authentication and provider-specific consent`, async (t) => {
    const { browser, issuer, hub } = await setup(t, name);

    const target = new URL(locationOf(await browser.visit('/auth/login')));

    assert.equal(target.searchParams.get('max_age'), '0');
    assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(target.searchParams.get('scope'), 'openid profile email offline_access');
    assert.equal(target.searchParams.get('prompt'), name === 'oidc' ? 'consent' : 'login');

    const response = await issuer.authorize(target.href);

    assert.equal(response.searchParams.get('iss'), issuer.settings.issuerUrl);
    assert.equal(locationOf(await browser.visit(response.href)), '/');

    const session = await browser.visit('/api/v1/session');

    assert.equal(session.status, 200);
    assert.equal((await session.json()).userId, 'person-original');

    const addresses = await hub.owner('GET', '/api/v1/public-addresses');

    assert.equal(addresses.status, 200);
    assert.ok(!addresses.body.items.some((entry: { type: string }) => entry.type === 'redirect_uri'));
  });
}

test('logout deletes the session before returning the provider logout URL', async (t) => {
  const fixture = await setup(t);
  const { browser, hub, issuer } = fixture;

  assert.equal((await login(fixture)).status, 302);

  const logout = await browser.visit('/api/v1/session', { method: 'DELETE', headers: { origin: hub.url } });
  const address = new URL((await logout.json()).logoutUrl);

  assert.equal(address.origin, issuer.settings.issuerUrl);
  assert.ok(address.searchParams.get('id_token_hint'));
  assert.equal(address.searchParams.get('client_id'), 'hub-test');
  assert.equal(address.searchParams.get('post_logout_redirect_uri'), hub.url);
  assert.equal((await browser.visit('/api/v1/session')).status, 401);
});

test('UserInfo supplies missing email and verification for the same subject', async (t) => {
  const fixture = await setup(t);
  fixture.issuer.omittedClaims.add('email');
  fixture.issuer.omittedClaims.add('email_verified');

  const response = await login(fixture);

  assert.equal(response.status, 302);
  assert.equal(fixture.issuer.userInfoCount, 1);
});

for (const verified of [false, 'true']) {
  test(`verification ${JSON.stringify(verified)} cannot link an owner`, async (t) => {
    const fixture = await setup(t);
    fixture.issuer.verified = verified;

    const response = await login(fixture);

    assert.equal(response.status, 403);
  });
}

for (const missing of ['auth_time', 'email', 'refresh token']) {
  test(`a missing ${missing} is named and creates no session`, async (t) => {
    const fixture = await setup(t);
    fixture.issuer.omittedClaims.add(missing);
    if (missing === 'email') {
      fixture.issuer.email = undefined;
    }

    if (missing === 'refresh token') {
      fixture.issuer.issueRefresh = false;
    }

    const response = await login(fixture);

    assert.equal(response.status, 502);
    assert.match((await response.json()).detail, new RegExp(missing));
    assert.equal((await fixture.browser.visit('/api/v1/session')).status, 401);
  });
}

test('a password entered five minutes before the callback still belongs to this attempt', async (t) => {
  const fixture = await setup(t);
  const started = Date.now();
  const clock = t.mock.method(Date, 'now', () => started);

  const target = locationOf(await fixture.browser.visit('/auth/login'));
  fixture.issuer.authenticationTime = Math.floor(started / 1000);

  clock.mock.mockImplementation(() => started + 300_000);
  const redirect = await fixture.issuer.authorize(target);
  const response = await fixture.browser.visit(redirect.href);

  assert.equal(response.status, 302);
});

for (const offset of [-300, 300]) {
  test(`rejects provider authentication ${offset} seconds from the attempt`, async (t) => {
    const fixture = await setup(t);
    fixture.issuer.authenticationTime = Math.floor(Date.now() / 1000) + offset;

    const response = await login(fixture);

    assert.equal(response.status, 502);
    assert.match((await response.json()).detail, /auth_time/);
  });
}

test('a token endpoint outage during the callback is unavailable, not a rejected login', async (t) => {
  const fixture = await setup(t);
  const redirect = await callback(fixture);
  fixture.issuer.unavailable = true;

  const response = await fixture.browser.visit(redirect.href);

  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'integration_unavailable');
});

test('failed rediscovery during a callback returns 503 and logs the upstream status', async (t) => {
  const fixture = await setup(t);
  const redirect = await callback(fixture);
  const later = Date.now() + 301_000;
  t.mock.method(Date, 'now', () => later);
  fixture.issuer.unavailable = true;

  const response = await fixture.browser.visit(redirect.href);

  assert.equal(response.status, 503);

  const failure = fixture.hub.events.find(({ operation }) => operation === 'discovery');
  assert.equal(failure?.error?.status, 503);
  assert.doesNotMatch(JSON.stringify(failure), /private-provider-description/);
});

for (const failure of ['timeout', 'network']) {
  test(`a ${failure} failure exchanging the code leaves the browser unauthenticated with 503`, async (t) => {
    const fixture = await setup(t);
    const redirect = await callback(fixture);
    const fetchNormally = globalThis.fetch;
    const endpoint = `${fixture.issuer.settings.issuerUrl}/token`;

    t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], options?: RequestInit) => {
      const address = input instanceof Request ? input.url : String(input);
      if (address !== endpoint) {
        return fetchNormally(input, options);
      }

      if (failure === 'timeout') {
        throw new DOMException('private-token-value', 'TimeoutError');
      }

      const cause = Object.assign(new Error('private-token-value'), { code: 'ECONNRESET' });
      throw new TypeError('fetch failed', { cause });
    });

    const response = await fixture.browser.visit(redirect.href);

    assert.equal(response.status, 503);
    assert.equal((await fixture.browser.visit('/api/v1/session')).status, 401);
    assert.doesNotMatch(JSON.stringify(fixture.hub.events), /private-token-value/);
  });
}

test('wrong callback iss is rejected before login', async (t) => {
  const fixture = await setup(t);
  const url = await callback(fixture);
  url.searchParams.set('iss', 'https://other.example.com');

  const response = await fixture.browser.visit(url.href);

  assert.equal(response.status, 502);
});

for (const rotate of [true, false]) {
  test(`console renewal survives an outage and a second check with rotation=${rotate}`, async (t) => {
    const fixture = await setup(t);
    const { hub, issuer, browser } = fixture;
    issuer.rotate = rotate;

    assert.equal((await login(fixture)).status, 302);

    await due(hub);
    issuer.unavailable = true;

    assert.equal((await browser.visit('/api/v1/session')).status, 503);

    issuer.unavailable = false;
    assert.equal((await browser.visit('/api/v1/session')).status, 200);

    await due(hub);

    assert.equal((await browser.visit('/api/v1/session')).status, 200);
    assert.doesNotMatch(
      JSON.stringify(hub.events.filter(({ event }) => String(event).startsWith('oidc_'))),
      /@|private-provider-description|test-only-client-secret|eyJ/,
    );
  });
}

test('a different subject on renewal ends the console session', async (t) => {
  const fixture = await setup(t);

  assert.equal((await login(fixture)).status, 302);

  fixture.issuer.subject = 'other-person';
  await due(fixture.hub);

  assert.equal((await fixture.browser.visit('/api/v1/session')).status, 401);
});

/** Reaches the real Hub consent page after completing the upstream sign-in. */
async function mcpLogin({ hub, browser, issuer }: Fixture): Promise<string> {
  assert.equal((await login({ hub, browser, issuer })).status, 302);
  await hub.connectRelay('office', [online('files', ['read'])]);
  await hub.expose('files');
  await browser.register();

  const interaction = locationOf(await browser.authorize(browser.resource));
  const target = locationOf(await browser.visit(interaction));

  assert.equal(new URL(target).searchParams.has('max_age'), false);

  const response = await issuer.authorize(target);
  const consent = locationOf(await browser.visit(response.href));

  assert.match(consent, /\/consent$/);
  assert.equal((await browser.visit(consent)).status, 200);

  const tokens = await browser.exchange(consent);

  assert.equal(tokens.status, 200);

  return tokens.refresh_token;
}

test('MCP consent and renewal recover with the same grant after a provider outage', async (t) => {
  const fixture = await setup(t);
  const token = await mcpLogin(fixture);

  fixture.issuer.unavailable = true;
  assert.equal((await fixture.browser.refresh(token)).error, 'temporarily_unavailable');

  fixture.issuer.unavailable = false;
  assert.equal((await fixture.browser.refresh(token)).status, 200);
});

test('disabling the account permanently ends the MCP grant', async (t) => {
  const fixture = await setup(t);
  const token = await mcpLogin(fixture);

  fixture.issuer.disabled = true;
  assert.equal((await fixture.browser.refresh(token)).error, 'invalid_grant');

  fixture.issuer.disabled = false;
  assert.equal((await fixture.browser.refresh(token)).error, 'invalid_grant');
});
