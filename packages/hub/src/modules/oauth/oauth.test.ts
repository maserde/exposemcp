import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { type TestContext, test } from 'node:test';
import { createHub } from '@exposemcp/hub/hub.ts';
import {
  Browser,
  clientRedirectUri,
  hasStoredLogin,
  locationOf,
  mcpResourceAddress,
  type OAuthResponseBody,
  startOAuthTestHub,
} from '@exposemcp/hub/testing/oauth-browser.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import pino from 'pino';
import { consentPage, errorPage } from './oauth-pages.ts';
import { RegistrationLimit } from './registration-limit.ts';

test('discovery advertises only code and rotating refresh grants', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  const response = await browser.visit('/.well-known/oauth-authorization-server');
  const metadata = (await response.json()) as OAuthResponseBody;

  assert.equal(metadata.issuer, testHub.url);
  assert.equal(metadata.client_id_metadata_document_supported, true);
  assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(metadata.grant_types_supported.sort(), ['authorization_code', 'refresh_token']);
  assert.deepEqual(metadata.response_types_supported, ['code']);
});

test('consent escapes client text and blocks framing and external content', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  assert.equal((await browser.register(clientRedirectUri, '<b>Test & "App"</b>')).status, 201);
  const path = await browser.login();
  const consent = await browser.visit(path);
  const body = await consent.text();

  assert.equal(consent.status, 200);
  assert.match(body, /&lt;b&gt;Test &amp; &quot;App&quot;&lt;\/b&gt;/);
  assert.match(body, /Signed in as <strong[^>]*><!--email_off-->Owner@example\.com<!--\/email_off-->/);
  assert.ok(body.includes(mcpResourceAddress) && body.includes(clientRedirectUri));
  assert.doesNotMatch(body, /refresh_1/);

  assert.equal(consent.headers.get('x-frame-options'), 'DENY');
  assert.equal(consent.headers.get('cache-control'), 'no-store, no-transform');

  const csp = consent.headers.get('content-security-policy')!;
  assert.match(
    csp,
    /^default-src 'none'; script-src 'nonce-[\w-]{43}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'$/,
  );
});

test('each page allows only the Tailwind file with its exact version, its hash and a new nonce', () => {
  const pages = [errorPage('invalid_request'), errorPage('invalid_request')];

  const nonces = pages.map(({ headers, html }) => {
    const nonce = headers['Content-Security-Policy']!.match(/script-src 'nonce-([\w-]{43})'/)?.[1];
    const scripts = html.match(/<script.*<\/script>/g);

    assert.deepEqual(scripts, [
      `<script nonce="${nonce}" src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5/dist/index.global.js" integrity="sha384-t+qLIxS5zM/KF99/doWY+dxTsavdvgayaZt8A9ntLsUjEkiXzYl5M3Ij8zVFPL9j" crossorigin="anonymous"></script>`,
    ]);

    return nonce;
  });

  assert.notEqual(nonces[0], nonces[1]);
});

test('authorization errors also prevent intermediary transformations', () => {
  const failure = errorPage('invalid_request');

  assert.equal(failure.headers['Cache-Control'], 'no-store, no-transform');
});

test('consent protects each address and escapes a closing marker in the client name', () => {
  const details = {
    clientId: 'client',
    clientName: 'Support <!--/email_off-->team@example.com',
    email: 'a&b@example.com',
    redirect: 'https://app.example.com/callback?user=a@example.com&view=1',
    mcp: 'files',
    resource: 'https://files.example.com/@reader',
    tools: { names: [], emptyMessage: 'No tools.' },
  };

  const { html } = consentPage(details);

  assert.ok(html.includes('<!--email_off-->a&amp;b@example.com<!--/email_off-->'));
  assert.ok(html.includes('<!--email_off-->Support &lt;!--/email_off--&gt;team@example.com<!--/email_off-->'));
  assert.ok(
    html.includes('<!--email_off-->https://app.example.com/callback?user=a@example.com&amp;view=1<!--/email_off-->'),
  );
  assert.ok(html.includes('<!--email_off-->https://files.example.com/@reader<!--/email_off-->'));
  assert.equal(html.match(/<!--\/email_off-->/g)?.length, 5);
});

test('consent rejects another origin', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  assert.equal((await browser.register(clientRedirectUri, '<b>Test & "App"</b>')).status, 201);
  const path = await browser.login();

  assert.equal((await browser.decide(path, 'allow', 'https://wrong.example.com')).status, 403);
});

test('consent requires the matching interaction cookie', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);
  await browser.register();
  const path = await browser.login();

  assert.equal((await browser.decide(path, 'allow', testHub.url, false)).status, 400);
});

test('consent cannot be submitted again after code exchange', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  assert.equal((await browser.register(clientRedirectUri, '<b>Test & "App"</b>')).status, 201);
  const path = await browser.login();

  const result = await browser.exchange(path);

  assert.equal(result.status, 200, result.error);

  assert.equal((await browser.decide(path)).status, 400);
});

test('the issued access token is scoped to one client and MCP', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  assert.equal((await browser.register(clientRedirectUri, '<b>Test & "App"</b>')).status, 201);
  const path = await browser.login();

  const result = await browser.exchange(path);

  assert.equal(result.status, 200, result.error);
  assert.equal(result.expires_in, 600);
  assert.ok(result.refresh_token);

  assert.equal(decodeProtectedHeader(result.access_token).alg, 'RS256');
  const claims = decodeJwt(result.access_token);
  assert.equal(claims.aud, mcpResourceAddress);
  assert.equal(claims.client_id, browser.client);
  assert.equal(claims.scope, 'mcp');
  assert.equal(claims.exp! - claims.iat!, 600);
});

test('the ID token releases only the subject as identity data', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  assert.equal((await browser.register(clientRedirectUri, '<b>Test & "App"</b>')).status, 201);
  const path = await browser.login();

  const result = await browser.exchange(path);

  const id = decodeJwt(result.id_token);
  assert.equal(id.sub, 'user_owner');
  assert.equal(id.email, undefined);
  assert.equal(id.name, undefined);
});

test('local verification rejects a wrong audience, an ID token and malformed input', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  const oauth = testHub.hub.oauth;

  assert.equal((await browser.register(clientRedirectUri, '<b>Test & "App"</b>')).status, 201);
  const path = await browser.login();

  const result = await browser.exchange(path);

  const claims = decodeJwt(result.access_token);

  const context = { requestId: 'verification' };
  assert.match(String(claims.grant_hash), /^[a-f0-9]{64}$/);
  assert.deepEqual(await oauth.verifyAccessToken(result.access_token, mcpResourceAddress, context), {
    userId: 'user_owner',
    clientId: browser.client,
    issuedAt: new Date(claims.iat! * 1000).toISOString(),
    grantHash: claims.grant_hash,
  });

  assert.equal(await oauth.verifyAccessToken(result.access_token, 'https://other.example.com/mcp', context), null);
  assert.equal(await oauth.verifyAccessToken(result.id_token, mcpResourceAddress, context), null);
  assert.equal(await oauth.verifyAccessToken('broken', mcpResourceAddress, context), null);
});

test('client lookup returns registered metadata or null', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  const oauth = testHub.hub.oauth;

  assert.equal((await browser.register(clientRedirectUri, '<b>Test & "App"</b>')).status, 201);

  assert.deepEqual(await oauth.resolveConsentClient(browser.client), {
    name: '<b>Test & "App"</b>',
    redirectUris: [clientRedirectUri],
  });

  assert.equal(await oauth.resolveConsentClient('unknown'), null);
});

test('credentials stay out of logs and plaintext database pages', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  assert.equal((await browser.register(clientRedirectUri, '<b>Test & "App"</b>')).status, 201);
  const path = await browser.login();

  const result = await browser.exchange(path);

  const log = JSON.stringify(testHub.events);
  const files = await Promise.all(
    [testHub.paths.database, `${testHub.paths.database}-wal`].map((file) => readFile(file)),
  );

  for (const secret of ['refresh_1', result.refresh_token, result.access_token, browser.verifier]) {
    assert.ok(!log.includes(secret));
    assert.ok(files.every((file) => !file.includes(secret)));
  }

  assert.doesNotMatch(log, /owner@example.com/i);
});

test('disconnect ends only the selected user login', async (t) => {
  const testHub = await startTestHub(t);
  await testHub.logIn();
  await testHub.connectRelay('office', [online('files', ['read'])]);
  const files = await testHub.expose('files');

  const email = 'reader@example.com';
  const created = await testHub.owner('POST', '/api/v1/users', { body: { email, mcpIds: [files.id] } });
  assert.equal(created.status, 201);

  testHub.workos.state.user = { id: 'reader', email, email_verified: true };
  testHub.workos.state.authTime = Math.floor(Date.now() / 1000);
  const session = await testHub.logIn();
  const cookie = session.cookies.find(({ name }) => name === '__Host-hub_session');
  assert.ok(cookie);
  const headers = { cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}`, origin: testHub.url };

  const browser = new Browser(testHub);
  assert.equal((await browser.register(clientRedirectUri, '<b>Test & "App"</b>')).status, 201);
  const result = await browser.exchange(await browser.login());
  assert.equal((await testHub.mcp(files.hostname, result.access_token, 'tools/list')).status, 200);

  const clients = await testHub.visitor('GET', '/api/v1/me/clients', { headers });
  const [client] = clients.body.items;
  assert.equal((await testHub.owner('GET', `/api/v1/clients/${client.id}`)).body.userEmail, email);

  testHub.workos.state.user = { id: 'user_owner', email: 'owner@example.com', email_verified: true };
  const other = await browser.exchange(await browser.login());
  assert.ok(await hasStoredLogin(testHub, 'reader', browser.client));

  const disconnected = await testHub.visitor('DELETE', `/api/v1/me/clients/${client.id}`, { headers });

  assert.equal(disconnected.status, 204);
  assert.equal(await hasStoredLogin(testHub, 'reader', browser.client), false);
  assert.ok(await hasStoredLogin(testHub, 'user_owner', browser.client));
  assert.equal((await browser.refresh(other.refresh_token)).status, 200);
  assert.equal((await browser.refresh(result.refresh_token)).error, 'invalid_grant');
});

test('an installed loopback client gets mcp without requesting a scope', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  assert.equal((await browser.register('http://127.0.0.1:51001/callback')).application_type, 'native');
  const first = await browser.exchange(await browser.login(''));

  assert.equal(first.status, 200);
  assert.equal(decodeJwt(first.access_token).scope, 'mcp');
  assert.ok(first.refresh_token);
});

test('a second app requires its own consent and can be denied', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  assert.equal((await browser.register('http://127.0.0.1:51001/callback')).application_type, 'native');
  const first = await browser.exchange(await browser.login(''));
  assert.equal(first.status, 200);

  assert.equal((await browser.register('cursor://anysphere.cursor-mcp/oauth/callback')).application_type, 'native');

  const path = await browser.login('mcp');
  assert.equal((await browser.visit(path)).status, 200);
  assert.equal((await browser.complete(path, 'cancel')).get('error'), 'access_denied');

  assert.equal(await hasStoredLogin(testHub, 'user_owner', browser.client), false);
  assert.equal(testHub.events.filter((e) => e.event === 'oauth.login').length, 2);
  assert.equal(testHub.events.filter((e) => e.event === 'oauth.cancelled').length, 1);
});

test('console login still works after MCP login', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  assert.equal((await browser.register('http://127.0.0.1:51001/callback')).application_type, 'native');
  const first = await browser.exchange(await browser.login(''));
  assert.equal(first.status, 200);

  assert.equal((await testHub.logIn()).status, 302);
});

test('authorization requires an exact known address', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();

  for (const resource of [
    null,
    'https://unknown.example.com/mcp',
    `${mcpResourceAddress}/`,
    `${mcpResourceAddress}?extra=yes`,
  ]) {
    assert.equal(new URL(locationOf(await browser.authorize(resource))).searchParams.get('error'), 'invalid_target');
  }
});

test('authorization requires PKCE', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();

  assert.equal(
    new URL(locationOf(await browser.authorize(mcpResourceAddress, 'mcp', false))).searchParams.get('error'),
    'invalid_request',
  );
});

test('code exchange rejects the wrong PKCE verifier', async (t) => {
  const browser = new Browser(await startOAuthTestHub(t));
  await browser.register();

  assert.equal((await browser.exchange(await browser.login(), 'x'.repeat(43))).error, 'invalid_grant');
});

test('hiding an MCP prevents both authorization and renewal', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();

  const tokens = await browser.exchange(await browser.login());
  const files = (await testHub.owner('GET', '/api/v1/mcps')).body.items[0];

  assert.equal((await testHub.owner('PATCH', `/api/v1/mcps/${files.id}`, { body: { exposed: false } })).status, 200);
  assert.equal(new URL(locationOf(await browser.authorize())).searchParams.get('error'), 'invalid_target');
  assert.equal((await browser.refresh(tokens.refresh_token)).error, 'invalid_target');
});

test('disabled protocol endpoints are not registered', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  for (const path of [
    '/oauth/device',
    '/oauth/introspect',
    '/oauth/userinfo',
    '/oauth/logout',
    '/.well-known/openid-configuration',
  ]) {
    assert.equal((await browser.visit(path)).status, 404);
  }
});

test('MCP hosts share Hub discovery but expose no other Hub OAuth routes', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const headers = { host: 'mcp-files.example.com' };

  for (const path of [
    '/oauth/authorize',
    '/oauth/authorize/test',
    '/oauth/login/test',
    '/oauth/login/test/consent',
    '/oauth/jwks',
  ]) {
    assert.equal((await testHub.visitor('GET', path, { headers })).status, 404);
  }

  for (const path of ['/oauth/token', '/oauth/revoke', '/oauth/register', '/oauth/login/test/consent']) {
    assert.equal((await testHub.visitor('POST', path, { headers })).status, 404);
  }

  const discovery = '/.well-known/oauth-authorization-server';
  const metadata = await testHub.visitor('GET', discovery, { headers: { host: new URL(testHub.url).host } });
  assert.equal(metadata.status, 200);
  assert.equal(metadata.body.issuer, testHub.url);

  for (const path of [discovery, `${discovery}/mcp`]) {
    const response = await testHub.visitor('GET', path, { headers });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, metadata.body);
  }
});

test('provider outage leaves the same refresh token retryable', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();
  const tokens = await browser.exchange(await browser.login());

  const state = testHub.workos.state;
  state.refresh = { status: 400, error: 'temporarily_unavailable' };

  const down = await browser.refresh(tokens.refresh_token);

  assert.equal(down.error, 'temporarily_unavailable');
  assert.ok(await hasStoredLogin(testHub, 'user_owner', browser.client));
  assert.ok(
    testHub.events.some(
      (event) =>
        event.event === 'oauth.unavailable' &&
        event.clientId === browser.client &&
        event.mcp === 'files' &&
        event.requestId,
    ),
  );

  state.refresh = { refreshToken: 'rotated-provider-secret' };
  const ok = await browser.refresh(tokens.refresh_token);

  assert.equal(ok.status, 200);
  assert.notEqual(ok.refresh_token, tokens.refresh_token);

  assert.doesNotMatch(JSON.stringify(testHub.events), /rotated-provider-secret|refresh_1|owner@example.com/i);
});

test('definitive refusal after provider rotation ends the grant', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();
  const tokens = await browser.exchange(await browser.login());
  const state = testHub.workos.state;

  state.refresh = { refreshToken: 'rotated-provider-secret' };
  const ok = await browser.refresh(tokens.refresh_token);

  assert.equal(ok.status, 200);
  assert.notEqual(ok.refresh_token, tokens.refresh_token);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(31000);
  state.refresh = { status: 400, error: 'invalid_grant' };
  assert.equal((await browser.refresh(ok.refresh_token)).error, 'invalid_grant');
  assert.equal(state.requests.at(-1)?.body.refresh_token, 'rotated-provider-secret');

  state.refresh = null;
  assert.equal((await browser.refresh(ok.refresh_token)).error, 'invalid_grant');
  assert.equal(await hasStoredLogin(testHub, 'user_owner', browser.client), false);
  assert.ok(
    testHub.events.some(
      (event) =>
        event.event === 'oauth.refused' &&
        event.clientId === browser.client &&
        event.mcp === 'files' &&
        event.requestId,
    ),
  );

  assert.doesNotMatch(JSON.stringify(testHub.events), /rotated-provider-secret|refresh_1|owner@example.com/i);
});

test('parallel rotation checks the login provider only once', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);
  await browser.register();
  const token = (await browser.exchange(await browser.login())).refresh_token;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

  const both = await Promise.all([browser.refresh(token), browser.refresh(token)]);

  assert.deepEqual(
    both.map((r) => r.status),
    [200, 200],
  );
  assert.notEqual(both[0].refresh_token, both[1].refresh_token);

  const next = await browser.refresh(both[0].refresh_token);
  assert.equal(next.status, 200);

  t.mock.timers.tick(29000);
  assert.equal((await browser.refresh(token)).status, 200);
  assert.equal(testHub.workos.state.requests.filter((r) => r.body.grant_type === 'refresh_token').length, 1);
});

test('a retry does not extend the grace period and late replay ends every branch', async (t) => {
  const browser = new Browser(await startOAuthTestHub(t));
  await browser.register();
  const token = (await browser.exchange(await browser.login())).refresh_token;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

  const next = await browser.refresh(token);
  t.mock.timers.tick(29000);
  const retry = await browser.refresh(token);

  assert.equal(next.status, 200);
  assert.equal(retry.status, 200);

  t.mock.timers.tick(2000);
  assert.equal((await browser.refresh(token)).error, 'invalid_grant');
  assert.equal((await browser.refresh(next.refresh_token)).error, 'invalid_grant');
  assert.equal((await browser.refresh(retry.refresh_token)).error, 'invalid_grant');
});

test('concurrent first requests expose the same public key', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  const jwks = await Promise.all([browser.visit('/oauth/jwks'), browser.visit('/oauth/jwks')]);
  const keys = await Promise.all(jwks.map((r) => r.json() as Promise<OAuthResponseBody>));

  assert.deepEqual(keys[0], keys[1]);
  assert.equal(keys[0].keys[0].d, undefined);
});

test('the registration window applies per address', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (let i = 0; i < 20; i++) {
    assert.equal((await browser.register()).status, 201);
  }

  assert.equal((await browser.register()).status, 429);
  assert.equal((await browser.register(clientRedirectUri, 'Other', '192.0.2.2')).status, 201);

  t.mock.timers.tick(3601000);

  assert.equal((await browser.register()).status, 201);
});

test('only unused registrations expire after an hour', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

  assert.equal((await browser.register()).status, 201);
  const unused = browser.client;

  assert.equal((await browser.register(clientRedirectUri, 'Other', '192.0.2.2')).status, 201);
  await browser.exchange(await browser.login());

  t.mock.timers.tick(3601000);
  assert.equal(await testHub.hub.oauth.resolveConsentClient(unused), null);
  assert.ok(await testHub.hub.oauth.resolveConsentClient(browser.client));
});

test('revoking a refresh token prevents renewal', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  assert.equal((await browser.register(clientRedirectUri, 'Other', '192.0.2.2')).status, 201);
  const tokens = await browser.exchange(await browser.login());

  const revoked = await browser.visit('/oauth/revoke', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: browser.client,
      token: tokens.refresh_token,
      token_type_hint: 'refresh_token',
    }),
  });

  assert.equal(revoked.status, 200);
  assert.equal((await browser.refresh(tokens.refresh_token)).error, 'invalid_grant');
});

test('private metadata addresses fail closed', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  browser.client = 'https://127.0.0.1/client.json';
  const response = await browser.authorize();

  assert.equal(response.status, 400);
  assert.match(await response.text(), /invalid_client/);
});

test('invalid registration returns an OAuth redirect error', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  const bad = await browser.register('bad');

  assert.equal(bad.status, 400);
  assert.equal(bad.error, 'invalid_redirect_uri');
});

test('Hub restart preserves signing keys and live grants', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);
  await browser.register();
  const tokens = await browser.exchange(await browser.login());

  const port = Number(new URL(testHub.url).port);
  await testHub.hub.close();
  const restarted = await createHub({
    paths: testHub.paths,
    logger: pino({ level: 'silent' }),
    workosApi: testHub.workos.api,
  });

  try {
    await restarted.publicServer.listen({ host: '127.0.0.1', port });

    assert.equal(
      (await restarted.oauth.verifyAccessToken(tokens.access_token, mcpResourceAddress, { requestId: 'restart' }))
        ?.userId,
      'user_owner',
    );
    assert.equal((await browser.refresh(tokens.refresh_token)).status, 200);
  } finally {
    await restarted.close();
  }
});

test('changing the issuer invalidates the provider cache', async (t) => {
  const testHub = await startTestHub(t);
  const oauth = testHub.hub.oauth;
  const { hubSettings } = oauth.options;

  const first = await oauth.current();
  assert.equal((await oauth.current()).provider, first.provider);

  await hubSettings.setUp({ publicUrl: 'https://new.example.com', ownerEmail: 'owner@example.com' });
  const changed = await oauth.current();

  assert.equal(changed.provider.issuer, 'https://new.example.com');
  assert.notEqual(first.provider, changed.provider);
});

test('replacing signing keys invalidates the provider cache', async (t) => {
  const testHub = await startTestHub(t);
  const oauth = testHub.hub.oauth;
  const { settings } = oauth.options;

  const changed = await oauth.current();

  await settings.delete('oauth_keys');
  const renewed = await oauth.current();

  assert.notEqual(renewed.provider, changed.provider);
  assert.notEqual(renewed.sealed, changed.sealed);
});

test('before setup no signing keys are created', async (t) => {
  const testHub = await startTestHub(t);
  const oauth = testHub.hub.oauth;
  const { settings } = oauth.options;

  await settings.deleteAll();

  const response = await testHub.visitor('GET', '/oauth/jwks');

  assert.equal(response.status, 503);
  assert.equal(response.body.code, 'setup_needed');
  assert.equal(await settings.find('oauth_keys'), null);
});

test('only one simultaneous consent can win', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();
  const path = await browser.login();

  const results = await Promise.all([browser.decide(path), browser.decide(path)]);

  assert.deepEqual(results.map((r) => r.status).sort(), [303, 400]);
});

test('pending login expires after ten minutes', async (t) => {
  const testHub = await startOAuthTestHub(t);

  const other = new Browser(testHub);
  await other.register();
  const pending = await other.login();

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(601000);
  assert.equal((await other.decide(pending)).status, 400);
});

test('a missing login or provider secret ends the grant', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);
  await browser.register();
  const records = testHub.hub.oauth.options.records;
  const original = records.login.bind(records);

  for (const missing of [true, false]) {
    const result = await browser.exchange(await browser.login());
    const stub = t.mock.method(records, 'login', async (id: string) => {
      const row = await original(id);
      return missing || !row ? undefined : { ...row, refresh_token: null };
    });

    assert.equal((await browser.refresh(result.refresh_token)).error, 'invalid_grant');
    stub.mock.restore();

    assert.equal(await hasStoredLogin(testHub, 'user_owner', browser.client), false);
  }
});

test('consent identifies the metadata hostname separately from app text', () => {
  const consent = consentPage({
    tools: { names: [], emptyMessage: 'No tools.' },
    clientId: 'https://client.example.com/document.json',
    clientName: '<script>',
    mcp: '<files>',
    email: 'a&b@example.com',
    redirect: 'https://app.example.com/?a=1&b=2',
    resource: mcpResourceAddress,
  });

  assert.match(consent.html, /Client host: client.example.com/);
  assert.match(consent.html, /not verified/);
  assert.match(consent.html, /a&amp;b/);
  assert.match(consent.html, /&lt;files&gt;/);
  assert.doesNotMatch(consent.html, /<script>/);
});

test('registration buckets fail closed at capacity and idle buckets expire', async (t) => {
  const limit = new RegistrationLimit();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (let i = 0; i < 10000; i++) {
    assert.ok(limit.accept(String(i)));
  }

  assert.equal(limit.accept('new'), false);

  t.mock.timers.tick(3600000);
  limit.prune();
  assert.ok(limit.accept('new'));
});

test('an app cannot revoke a different client token', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();
  const result = await browser.exchange(await browser.login());

  const other = new Browser(testHub);
  await other.register();
  await other.visit('/oauth/revoke', {
    method: 'POST',
    body: new URLSearchParams({ client_id: other.client, token: result.refresh_token }),
  });

  const next = await browser.token({
    grant_type: 'refresh_token',
    refresh_token: result.refresh_token,
    scope: 'openid',
  });

  assert.equal(next.status, 200);
});

test('scope narrowing retains the required mcp scope', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();
  const result = await browser.exchange(await browser.login());

  const next = await browser.token({
    grant_type: 'refresh_token',
    refresh_token: result.refresh_token,
    scope: 'openid',
  });

  assert.equal(next.status, 200);
  assert.equal(decodeJwt(next.access_token).scope, 'mcp');
});

/** Serves test metadata while preserving the library's fetch options and validation. */
function mockClientMetadata(t: TestContext): string[] {
  const original = globalThis.fetch;
  const client = 'https://app.example.com/client.json';
  const seen: string[] = [];

  t.mock.method(
    globalThis,
    'fetch',
    async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
      const value = String(input);
      if (!value.startsWith('https://app.example.com/')) {
        return original(input, init);
      }

      assert.equal(init?.redirect, 'manual');
      assert.ok(init?.signal);
      assert.ok(init && 'dispatcher' in init);
      seen.push(value);

      if (value.endsWith('redirect.json')) {
        return Response.redirect(client, 302);
      }

      const metadata = {
        client_id: value,
        client_name: 'Example',
        redirect_uris: [clientRedirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      };

      return new Response(JSON.stringify(metadata) + (value.endsWith('big.json') ? ' '.repeat(5121) : ''), {
        headers: { 'content-type': 'application/json' },
      });
    },
  );

  return seen;
}

test('a validated metadata app completes consent and code exchange', async (t) => {
  const browser = new Browser(await startOAuthTestHub(t));
  const seen = mockClientMetadata(t);
  browser.client = 'https://app.example.com/client.json';

  const path = await browser.login();

  assert.match(await (await browser.visit(path)).text(), /Client host: app.example.com/);
  assert.equal((await browser.exchange(path)).status, 200);
  assert.ok(seen.includes(browser.client));
});

for (const file of ['redirect.json', 'big.json']) {
  test(`client lookup rejects unsafe metadata from ${file}`, async (t) => {
    const testHub = await startOAuthTestHub(t);
    mockClientMetadata(t);

    assert.equal(await testHub.hub.oauth.resolveConsentClient(`https://app.example.com/${file}`), null);
  });
}

test('authorization codes expire after one minute', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const params = await browser.complete(await browser.login());
  t.mock.timers.tick(61000);

  assert.equal(
    (
      await browser.token({
        grant_type: 'authorization_code',
        redirect_uri: clientRedirectUri,
        code: params.get('code')!,
        code_verifier: browser.verifier,
        resource: mcpResourceAddress,
      })
    ).error,
    'invalid_grant',
  );
});

test('local verification rejects an expired access token', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);
  await browser.register();
  const tokens = await browser.exchange(await browser.login());

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(601_000);

  assert.equal(
    await testHub.hub.oauth.verifyAccessToken(tokens.access_token, mcpResourceAddress, { requestId: 'expired' }),
    null,
  );
});

test('rotation renews the thirty-day idle lifetime', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

  const first = await browser.exchange(await browser.login());
  t.mock.timers.tick(29 * 86_400_000);
  const rotated = await browser.refresh(first.refresh_token);

  assert.equal(rotated.status, 200);

  t.mock.timers.tick(2 * 86_400_000);
  const later = await browser.refresh(rotated.refresh_token);
  assert.equal(later.status, 200);

  t.mock.timers.tick(30 * 86_400_000 + 1000);
  assert.equal((await browser.refresh(later.refresh_token)).error, 'invalid_grant');
});

test('an expired grant no longer identifies a user', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);

  await browser.register();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

  const issued = await browser.exchange(await browser.login());
  const context = { requestId: 'expired-grant' };
  const { oauth } = testHub.hub;

  const token = await oauth.verifyAccessToken(issued.access_token, mcpResourceAddress, context);
  assert.ok(token);
  assert.ok(await oauth.findSavedGrant(token, context));

  t.mock.timers.tick(366 * 86_400_000);
  assert.equal(await oauth.findSavedGrant(token, context), null);
});

test('a failed interaction result removes the grant and logs no exception content', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);
  await browser.register();
  const path = await browser.login();

  const { provider } = await testHub.hub.oauth.current();
  t.mock.method(provider, 'interactionResult', async (): Promise<never> => {
    throw new Error('secret-from-provider@example.com');
  });

  const response = await browser.decide(path);

  assert.equal(response.status, 500);
  assert.equal(await hasStoredLogin(testHub, 'user_owner', browser.client), false);
  assert.ok(
    testHub.events.some(
      (e) => e.event === 'oauth.error' && e.clientId === browser.client && e.requestId && e.mcp === 'files',
    ),
  );
  assert.doesNotMatch(JSON.stringify(testHub.events) + (await response.text()), /secret-from-provider/);
});

test('unexpected local errors retain their class, code and safe message', async (t) => {
  const testHub = await startOAuthTestHub(t);
  const browser = new Browser(testHub);
  await browser.register();
  const path = await browser.login();
  const { provider } = await testHub.hub.oauth.current();

  t.mock.method(provider, 'interactionResult', async (): Promise<never> => {
    throw Object.assign(new Error('Database is busy'), { code: 'SQLITE_BUSY' });
  });

  assert.equal((await browser.decide(path)).status, 500);

  const failure = testHub.events.find((entry) => entry.event === 'oauth.error');
  assert.equal(failure?.error.name, 'Error');
  assert.equal(failure?.error.code, 'SQLITE_BUSY');
  assert.equal(failure?.error.message, 'Database is busy');
});
