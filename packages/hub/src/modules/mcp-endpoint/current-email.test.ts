import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { LocalIssuer } from '@exposemcp/hub/testing/local-oidc.ts';
import {
  Browser,
  legacyGrant,
  locationOf,
  type OAuthResponseBody,
  type OAuthTestHub,
} from '@exposemcp/hub/testing/oauth-browser.ts';
import { startAccessHub } from '@exposemcp/hub/testing/start-access-hub.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';

const email = 'bob@example.com';

/** Checks the persisted link, not just the status of the call. */
async function linkedAccount(hub: OAuthTestHub): Promise<string | null> {
  const database = openDatabase(hub.paths.database);
  try {
    const entry = await database
      .selectFrom('users')
      .select('login_user_id')
      .where('email', '=', email)
      .executeTakeFirstOrThrow();

    return entry.login_user_id;
  } finally {
    await database.destroy();
  }
}

/** Lists the address in a later whole second than the original sign-in. */
async function listBob(hub: OAuthTestHub, mcpId: string): Promise<string> {
  await delay(1050);

  const created = await hub.owner('POST', '/api/v1/users', { body: { email, mcpIds: [mcpId] } });
  assert.equal(created.status, 201);

  return created.body.id;
}

test('WorkOS: an old grant cannot claim a reassigned address before Bob connects', async (t) => {
  const hub = await startAccessHub(t);
  const mallory = { id: 'mallory', email, email_verified: true };
  hub.workos.state.users.push(mallory);
  const token = await legacyGrant(t, hub, () => hub.tokens.issue(hub.files.hostname, { sub: mallory.id }));

  mallory.email = 'mallory@example.com';
  await listBob(hub, hub.files.id);

  const denied = await hub.mcp(hub.files.hostname, token, 'tools/list');

  assert.deepEqual([denied.status, await linkedAccount(hub)], [403, null]);

  const pending = await hub.owner('GET', '/api/v1/clients?status=pending');
  assert.deepEqual(pending.body.items, []);

  hub.workos.state.users.push({ id: 'bob', email, email_verified: true });
  const current = await hub.tokens.issue(hub.files.hostname, { sub: 'bob' });
  const allowed = await hub.mcp(hub.files.hostname, current, 'tools/list');

  assert.deepEqual([allowed.status, await linkedAccount(hub)], [200, 'bob']);
});

/** Counts only provider refreshes, excluding registrations and sign-ins. */
function renewals(hub: OAuthTestHub): number {
  return hub.workos.state.requests.filter(({ body }) => body.grant_type === 'refresh_token').length;
}

interface ConnectedApp {
  hub: Awaited<ReturnType<typeof startAccessHub>>;
  browser: Browser;
  tokens: OAuthResponseBody;
}

/** Keeps the app refresh token available for overlapping requests. */
async function connect(t: TestContext): Promise<ConnectedApp> {
  const hub = await startAccessHub(t);
  hub.workos.state.user = { id: 'bob', email, email_verified: true };

  const browser = new Browser(hub);
  browser.resource = `https://${hub.files.hostname}/mcp`;
  await browser.register();

  const tokens = await legacyGrant(t, hub, async () => browser.exchange(await browser.login()));
  assert.equal(tokens.status, 200);

  return { hub, browser, tokens };
}

test('consent after listing cannot make a previous provider answer current', async (t) => {
  const hub = await startAccessHub(t);
  hub.workos.state.user = { id: 'mallory', email, email_verified: true };
  const browser = new Browser(hub);
  browser.resource = `https://${hub.files.hostname}/mcp`;
  await browser.register();
  const consent = await browser.login();

  hub.workos.state.user.email = 'changed@example.com';
  await listBob(hub, hub.files.id);

  const denied = await browser.decide(consent);

  assert.deepEqual([denied.status, await linkedAccount(hub), renewals(hub)], [403, null, 0]);
  assert.match(await denied.text(), /users list/);
  assert.equal((await browser.decide(consent)).status, 400);
});

test('a newly matching email becomes eligible at the next app renewal', async (t) => {
  const { hub, browser, tokens } = await connect(t);
  const changed = 'changed@example.com';
  hub.workos.state.user.email = changed;
  const body = { email: changed, mcpIds: [hub.files.id] };
  const created = await hub.owner('POST', '/api/v1/users', { body });
  assert.equal(created.status, 201);

  const before = await hub.mcp(hub.files.hostname, tokens.access_token, 'tools/list');

  assert.deepEqual([before.status, renewals(hub)], [403, 0]);

  const renewed = await browser.refresh(tokens.refresh_token);
  const after = await hub.mcp(hub.files.hostname, renewed.access_token, 'tools/list');

  assert.deepEqual([after.status, renewals(hub)], [200, 1]);
});

test('concurrent first calls and an app refresh share one renewal and one link', async (t) => {
  const { hub, browser, tokens } = await connect(t);
  await listBob(hub, hub.files.id);

  const requests = Array.from({ length: 12 }, () => hub.mcp(hub.files.hostname, tokens.access_token, 'tools/list'));
  const [renewed, ...responses] = await Promise.all([browser.refresh(tokens.refresh_token), ...requests]);

  assert.equal(renewed.status, 200);
  assert.ok(responses.every(({ status }) => status === 200));
  assert.equal(hub.events.filter(({ event }) => event === 'user_linked').length, 1);
  assert.equal(renewals(hub), 1);

  const next = await hub.mcp(hub.files.hostname, renewed.access_token, 'tools/list');

  assert.equal(next.status, 200);
  assert.equal(renewals(hub), 1);
});

test('an entry re-added after a recent token check requires new evidence', async (t) => {
  const { hub, browser, tokens } = await connect(t);
  const first = await listBob(hub, hub.files.id);
  const renewed = await browser.refresh(tokens.refresh_token);
  assert.equal(renewed.status, 200);
  assert.equal((await hub.owner('DELETE', `/api/v1/users/${first}`)).status, 204);

  await listBob(hub, hub.files.id);
  hub.workos.state.user.email = 'changed@example.com';
  const response = await hub.mcp(hub.files.hostname, renewed.access_token, 'tools/list');

  assert.equal(response.status, 403);
  assert.equal(await linkedAccount(hub), null);
  assert.equal(renewals(hub), 2);
});

test('an old grant with the same verified address connects once without another sign-in', async (t) => {
  const { hub, tokens } = await connect(t);
  const before = await hub.mcp(hub.files.hostname, tokens.access_token, 'tools/list');
  assert.equal(before.status, 403);
  assert.equal(renewals(hub), 0);

  await listBob(hub, hub.files.id);
  const first = await hub.mcp(hub.files.hostname, tokens.access_token, 'tools/list');
  const second = await hub.mcp(hub.files.hostname, tokens.access_token, 'tools/list');

  assert.deepEqual([first.status, second.status, renewals(hub)], [200, 200, 1]);
  assert.equal(await linkedAccount(hub), 'bob');
});

test('the owner never renews to acquire a listed identity', async (t) => {
  const hub = await startAccessHub(t);
  await hub.logIn();
  hub.workos.state.user.email = email;
  const token = await hub.tokens.issue(hub.files.hostname);
  await listBob(hub, hub.files.id);

  await hub.mcp(hub.files.hostname, token, 'tools/list');

  assert.equal(renewals(hub), 0);
  assert.equal(await linkedAccount(hub), null);
});

test('WorkOS no longer verifies the same email', async (t) => {
  const { hub, tokens } = await connect(t);
  await listBob(hub, hub.files.id);
  hub.workos.state.user.email_verified = false;

  const response = await hub.mcp(hub.files.hostname, tokens.access_token, 'tools/list');

  assert.deepEqual([response.status, await linkedAccount(hub)], [403, null]);
});

test('a definitive refusal ends the exact grant', async (t) => {
  const { hub, tokens } = await connect(t);
  const other = await legacyGrant(t, hub, () => hub.tokens.issue(hub.files.hostname, { sub: 'bob' }));
  await listBob(hub, hub.files.id);
  hub.workos.state.refresh = { status: 400, error: 'invalid_grant' };

  const first = await hub.mcp(hub.files.hostname, tokens.access_token, 'tools/list');
  hub.workos.state.refresh = null;
  const retry = await hub.mcp(hub.files.hostname, tokens.access_token, 'tools/list');

  assert.deepEqual([first.status, retry.status, await linkedAccount(hub)], [401, 401, null]);
  assert.equal((await hub.mcp(hub.files.hostname, other, 'tools/list')).status, 200);
});

interface IssuerApp {
  hub: OAuthTestHub;
  issuer: LocalIssuer;
  mcpId: string;
  entryId: string;
  browser: Browser;
  hostname: string;
  tokens: OAuthResponseBody;
}

/** Exchanges a real signed provider response through Hub consent. */
async function signIn(browser: Browser, issuer: LocalIssuer): Promise<OAuthResponseBody> {
  await browser.register();
  const interaction = locationOf(await browser.authorize(browser.resource));
  const target = locationOf(await browser.visit(interaction));
  const callback = await issuer.authorize(target);

  const tokens = await browser.exchange(locationOf(await browser.visit(callback.href)));
  assert.equal(tokens.status, 200);

  return tokens;
}

/** Creates a real OIDC grant before the owner lists its address. */
async function connectIssuer(t: TestContext, provider: 'oidc' | 'keycloak' = 'oidc'): Promise<IssuerApp> {
  const issuer = new LocalIssuer(t);
  const hub = await startTestHub(t, { setupInput: (url) => issuer.setup(url, provider) });
  await hub.connectRelay('office', [online('files', ['read'])]);
  const files = await hub.expose('files');

  issuer.email = email;
  const browser = new Browser(hub);
  browser.resource = `https://${files.hostname}/mcp`;
  const tokens = await legacyGrant(t, hub, () => signIn(browser, issuer));
  const entryId = await listBob(hub, files.id);

  return { hub, issuer, browser, hostname: files.hostname, mcpId: files.id, entryId, tokens };
}

for (const provider of ['oidc', 'keycloak'] as const) {
  test(`${provider}: the old account cannot claim Bob's address and Bob can still connect`, async (t) => {
    const { hub, issuer, hostname, tokens } = await connectIssuer(t, provider);
    issuer.email = 'changed@example.com';

    const denied = await hub.mcp(hostname, tokens.access_token, 'tools/list');

    assert.deepEqual([denied.status, await linkedAccount(hub)], [403, null]);

    issuer.subject = 'bob';
    issuer.email = email;
    const browser = new Browser(hub);
    browser.resource = `https://${hostname}/mcp`;
    const current = await signIn(browser, issuer);
    const allowed = await hub.mcp(hostname, current.access_token, 'tools/list');

    assert.deepEqual([allowed.status, await linkedAccount(hub)], [200, 'bob']);
  });
}

test('a changed signed subject ends the grant without linking anyone', async (t) => {
  const { hub, issuer, hostname, tokens } = await connectIssuer(t);
  issuer.subject = 'somebody-else';

  const response = await hub.mcp(hostname, tokens.access_token, 'tools/list');

  assert.deepEqual([response.status, await linkedAccount(hub)], [401, null]);
});

test('missing identity is checked once across repeated calls and never links the saved email', async (t) => {
  const { hub, issuer, hostname, browser, tokens } = await connectIssuer(t);
  issuer.email = undefined;
  const provider = hub.hub.oauth.options.login;
  const checks = t.mock.method(provider, 'checkLogin');

  const denied = await hub.mcp(hostname, tokens.access_token, 'tools/list');
  const repeated = await hub.mcp(hostname, tokens.access_token, 'tools/list');
  const renewed = await browser.refresh(tokens.refresh_token);

  assert.deepEqual([denied.status, repeated.status, renewed.status, await linkedAccount(hub)], [403, 403, 200, null]);
  assert.equal(checks.mock.callCount(), 1);
  assert.equal(issuer.userInfoCount, 1);
});

test('a missing identity is checked again when the 30 second cache expires', async (t) => {
  const { hub, issuer, hostname, tokens } = await connectIssuer(t);
  const checks = t.mock.method(hub.hub.oauth.options.login, 'checkLogin');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  issuer.email = undefined;

  const first = await hub.mcp(hostname, tokens.access_token, 'tools/list');
  assert.equal(first.status, 403);

  issuer.email = email;
  t.mock.timers.tick(29_999);
  const cached = await hub.mcp(hostname, tokens.access_token, 'tools/list');

  assert.equal(cached.status, 403);
  assert.equal(checks.mock.callCount(), 1);

  t.mock.timers.tick(1);
  const fresh = await hub.mcp(hostname, tokens.access_token, 'tools/list');

  assert.equal(fresh.status, 200);
  assert.equal(checks.mock.callCount(), 2);
});

test('a newer entry bypasses a recent check with no identity', async (t) => {
  const { hub, issuer, hostname, browser, tokens, mcpId, entryId } = await connectIssuer(t);
  const checks = t.mock.method(hub.hub.oauth.options.login, 'checkLogin');
  issuer.email = undefined;

  const renewed = await browser.refresh(tokens.refresh_token);
  assert.equal(renewed.status, 200);

  const removed = await hub.owner('DELETE', `/api/v1/users/${entryId}`);
  assert.equal(removed.status, 204);

  issuer.email = email;
  await listBob(hub, mcpId);

  const result = await hub.mcp(hostname, renewed.access_token, 'tools/list');

  assert.equal(result.status, 200);
  assert.equal(checks.mock.callCount(), 2);
  assert.equal(await linkedAccount(hub), 'person-original');
});

test('a token endpoint outage returns 503 and the same app can retry', async (t) => {
  const { hub, issuer, hostname, tokens } = await connectIssuer(t);
  issuer.unavailable = true;

  const response = await hub.mcp(hostname, tokens.access_token, 'tools/list');

  assert.deepEqual([response.status, await linkedAccount(hub)], [503, null]);

  issuer.unavailable = false;
  const recovered = await hub.mcp(hostname, tokens.access_token, 'tools/list');

  assert.equal(recovered.status, 200);
});

test('without a renewed ID token the new access token retrieves the current UserInfo', async (t) => {
  const { hub, issuer, hostname, tokens } = await connectIssuer(t);
  const fetchNormally = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], options?: RequestInit) => {
    const response = await fetchNormally(input, options);
    const url = input instanceof Request ? input.url : String(input);
    if (url !== `${issuer.settings.issuerUrl}/token`) {
      return response;
    }

    const body = await response.json();
    delete body.id_token;

    return Response.json(body);
  });

  const result = await hub.mcp(hostname, tokens.access_token, 'tools/list');

  assert.equal(result.status, 200);
  assert.equal(issuer.userInfoCount, 1);
  assert.equal(await linkedAccount(hub), 'person-original');
});

test('UserInfo failure preserves the rotated token for the next provider renewal', async (t) => {
  const { hub, issuer, hostname, browser, tokens } = await connectIssuer(t);
  issuer.omittedClaims.add('email');
  const fetchNormally = globalThis.fetch;
  const outage = t.mock.method(
    globalThis,
    'fetch',
    async (input: Parameters<typeof fetch>[0], options?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === `${issuer.settings.issuerUrl}/me`) {
        return new Response(null, { status: 503 });
      }

      return fetchNormally(input, options);
    },
  );

  const renewed = await browser.refresh(tokens.refresh_token);

  assert.equal(renewed.status, 200);
  assert.equal(await linkedAccount(hub), null);
  assert.ok(hub.events.some(({ operation }) => operation === 'renew-identity'));

  outage.mock.restore();
  const recovered = await hub.mcp(hostname, renewed.access_token, 'tools/list');

  assert.equal(recovered.status, 200);
  assert.equal(issuer.userInfoCount, 1);
  assert.equal(await linkedAccount(hub), 'person-original');
});
