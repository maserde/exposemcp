import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { providerAddress } from '@exposemcp/hub/settings/integrations.ts';
import { setUpHub } from '@exposemcp/hub/setup/set-up-hub.ts';
import { LocalIssuer } from '@exposemcp/hub/testing/local-oidc.ts';
import type { OAuthTestHub } from '@exposemcp/hub/testing/oauth-browser.ts';
import { startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import { DiscoveryCache, discover, testClient } from './oidc-discovery.ts';
import { isProviderOutage, safeOidcError } from './oidc-errors.ts';

const publicUrl = 'https://hub.example.com';
const redirect = `${publicUrl}/auth/callback`;

/** Returns raw persisted values to prove a rejected operation did not update even a timestamp. */
async function snapshot(hub: OAuthTestHub): Promise<string> {
  const db = openDatabase(hub.paths.database);
  try {
    return JSON.stringify(await db.selectFrom('settings').selectAll().orderBy('name').execute());
  } finally {
    await db.destroy();
  }
}

/** Starts a provider for the standalone settings probe. */
async function start(t: TestContext): Promise<LocalIssuer> {
  const issuer = new LocalIssuer(t);
  await issuer.setup(publicUrl);

  return issuer;
}

test('issuer preserves realm path and exact final slash and excludes credentials, queries and fragments', () => {
  for (const address of ['https://id.example.com/realms/team/', 'http://localhost:5000', 'http://127.0.0.1/realm']) {
    assert.equal(providerAddress.parse(address), address);
  }

  for (const address of [
    'http://id.example.com',
    'https://a:b@id.example.com',
    'https://id.example.com?',
    'https://id.example.com#',
    'https://name@id.example.com',
  ]) {
    assert.equal(providerAddress.safeParse(address).success, false);
  }
});

test('Keycloak setup rejects disabled standard flow even when the token probe returns invalid_grant', async (t) => {
  const issuer = await start(t);
  issuer.metadata.authorization_endpoint = `${issuer.settings.issuerUrl}/disabled-flow`;

  await assert.rejects(testClient(issuer.settings, redirect, 'keycloak'), /standard flow/i);
});

const failures = [
  ['exact issuer', { issuer: 'https://other.example.com' }],
  ['authorization code flow', { response_types_supported: ['token'] }],
  ['PKCE S256', { code_challenge_methods_supported: ['plain'] }],
  ['refresh tokens', { grant_types_supported: ['authorization_code'] }],
  ['signed ID tokens', { id_token_signing_alg_values_supported: ['none'] }],
] as const;

for (const [item, metadata] of failures) {
  test(`settings name missing ${item}`, async (t) => {
    const issuer = await start(t);
    Object.assign(issuer.metadata, metadata);

    await assert.rejects(testClient(issuer.settings, redirect), new RegExp(`\\b${item}\\b`));
  });
}

test('one rejection names all missing metadata capabilities together', async (t) => {
  const issuer = await start(t);
  Object.assign(issuer.metadata, ...failures.map(([, metadata]) => metadata));

  await assert.rejects(testClient(issuer.settings, redirect), (error: Error) => {
    for (const [item] of failures) {
      assert.match(error.message, new RegExp(`\\b${item}\\b`));
    }

    return true;
  });
});

test('missing discovery fails before a client probe', async (t) => {
  const issuer = await start(t);
  issuer.unavailable = true;

  await assert.rejects(testClient(issuer.settings, redirect), /discovery/);
});

test('a trailing slash changes the issuer even when both discovery addresses match', async (t) => {
  const issuer = await start(t);

  await assert.rejects(
    testClient({ ...issuer.settings, issuerUrl: `${issuer.settings.issuerUrl}/` }, redirect),
    /exact issuer/,
  );
});

test('a provider without claims_supported can prove client authentication', async (t) => {
  const issuer = await start(t);
  issuer.metadata.claims_supported = undefined;

  await testClient(issuer.settings, redirect);
});

test('Keycloak 26.8.4 accepts an incomplete claims_supported list without email_verified', async (t) => {
  const issuer = await start(t);
  issuer.metadata.claims_supported = [
    'iss',
    'sub',
    'aud',
    'exp',
    'iat',
    'auth_time',
    'name',
    'given_name',
    'family_name',
    'preferred_username',
    'email',
    'acr',
    'azp',
    'nonce',
  ];

  await testClient(issuer.settings, redirect);

  assert.equal(issuer.discoveryCount, 1);
});

for (const [status, code] of [
  [400, 'invalid_client'],
  [400, 'unauthorized_client'],
  [401, 'invalid_request'],
] as const) {
  test(`the credential probe identifies ${status} ${code} as a client rejection`, async (t) => {
    const issuer = await start(t);
    issuer.tokenError = { status, code };

    await assert.rejects(testClient(issuer.settings, redirect), /client ID or client secret/);
  });
}

// The SDK parses OAuth error bodies only for 4xx; a 5xx exposes its HTTP status and SDK code.
for (const [status, code, expectedCode] of [
  [503, 'temporarily_unavailable', 'OAUTH_RESPONSE_IS_NOT_CONFORM'],
  [400, 'invalid_request', 'invalid_request'],
  [400, 'private-code-value', 'OAUTH_RESPONSE_BODY_ERROR'],
] as const) {
  test(`the token probe distinguishes HTTP ${status} ${code} from bad credentials`, async (t) => {
    const issuer = await start(t);
    issuer.tokenError = { status, code };

    await assert.rejects(testClient(issuer.settings, redirect), (error: Error) => {
      assert.match(error.message, /token endpoint did not answer as expected/);
      assert.match(error.message, new RegExp(`HTTP ${status}`));
      assert.doesNotMatch(error.message, /client secret|private-code-value|private-provider-description/);
      assert.ok(error.message.includes(expectedCode));

      return true;
    });
  });
}

test('discovery retains the wrapped network failure but diagnostics omit provider text', async (t) => {
  const issuer = await start(t);
  const network = Object.assign(new Error('private-code-value'), { code: 'ECONNREFUSED' });
  const failure = new TypeError('fetch failed', { cause: network });
  t.mock.method(globalThis, 'fetch', async () => {
    throw failure;
  });

  await assert.rejects(discover(issuer.settings), (error: Error) => {
    assert.equal(error.cause, failure);
    assert.deepEqual(safeOidcError(error), { name: 'TypeError', causeCode: 'ECONNREFUSED' });
    assert.equal(isProviderOutage(error), true);

    return true;
  });
});

test('timeouts are transport failures and not invalid provider responses', () => {
  const timeout = new DOMException('private-code-value', 'TimeoutError');

  assert.equal(isProviderOutage(timeout), true);
  assert.doesNotMatch(JSON.stringify(safeOidcError(timeout)), /private-code-value/);
});

test('discovery is reused until settings change or the five minute lifetime expires', async (t) => {
  const issuer = await start(t);
  const cache = new DiscoveryCache();

  const initial = await cache.get(issuer.settings);
  assert.equal(await cache.get({ ...issuer.settings }), initial);

  const changed = { ...issuer.settings, clientSecret: 'new-test-secret' };
  const next = await cache.get(changed);
  assert.notEqual(next, initial);

  const later = Date.now() + 301_000;
  t.mock.method(Date, 'now', () => later);

  assert.notEqual(await cache.get(changed), next);
  assert.equal(issuer.discoveryCount, 3);
});

test('wrong client credentials never replace the encrypted secret or appear in the response', async (t) => {
  const issuer = new LocalIssuer(t);
  const hub = await startTestHub(t, { setupInput: (url) => issuer.setup(url) });
  const before = await snapshot(hub);
  assert.ok(!before.includes(issuer.settings.clientSecret));

  const path = '/api/v1/integrations/oidc';
  const response = await hub.owner('GET', path);

  assert.equal(response.body.settings.clientSecret, '••••cret');

  const body = { ...issuer.settings, clientSecret: 'wrong-test-secret' };
  const refused = await hub.owner('PUT', path, { body });

  assert.equal(refused.status, 422);
  assert.match(refused.body.detail, /client secret/);
  assert.doesNotMatch(JSON.stringify([refused.body, hub.events]), /wrong-test-secret/);

  await assert.rejects(
    setUpHub(hub.paths, { publicUrl: hub.url, ownerEmail: 'owner@example.com', provider: 'oidc', settings: body }),
    /client secret/,
  );

  assert.equal(await snapshot(hub), before);
});

for (const change of ['provider', 'identity']) {
  test(`setup and integration changes refuse another ${change} without writes`, async (t) => {
    const issuer = new LocalIssuer(t);
    const hub = await startTestHub(t, { setupInput: (url) => issuer.setup(url) });
    const before = await snapshot(hub);

    const provider = change === 'provider' ? 'keycloak' : 'oidc';
    const { clientId, clientSecret, issuerUrl } = issuer.settings;
    const settings = { clientId, clientSecret, issuerUrl: change === 'identity' ? `${issuerUrl}/` : issuerUrl };

    await assert.rejects(
      setUpHub(hub.paths, { publicUrl: hub.url, ownerEmail: 'new@example.com', provider, settings }),
      /hub login-provider change/,
    );

    const response = await hub.owner('PUT', `/api/v1/integrations/${provider}`, { body: settings });

    assert.equal(response.status, 409);
    assert.match(response.body.detail, /hub login-provider change/);
    assert.equal(await snapshot(hub), before);
  });
}

test('deletion preserves the issuer and same-identity repair restores login', async (t) => {
  const issuer = new LocalIssuer(t);
  const hub = await startTestHub(t, { setupInput: (url) => issuer.setup(url) });
  const path = '/api/v1/integrations/oidc';

  assert.equal((await hub.owner('DELETE', path)).status, 204);
  assert.equal((await hub.visitor('GET', '/auth/login')).status, 503);

  const other = { ...issuer.settings, issuerUrl: `${issuer.settings.issuerUrl}/other` };
  assert.equal((await hub.owner('PUT', path, { body: other })).status, 409);

  assert.equal((await hub.owner('PUT', path, { body: issuer.settings })).status, 200);
  assert.equal((await hub.visitor('GET', '/auth/login')).status, 302);
});

test('legacy Hub without a provider setting retains WorkOS and rejects a different AuthKit identity', async (t) => {
  const hub = await startTestHub(t);
  const db = openDatabase(hub.paths.database);
  try {
    await db.deleteFrom('settings').where('name', '=', 'login_provider').execute();
  } finally {
    await db.destroy();
  }

  assert.equal((await hub.logIn()).status, 302);
  const before = await snapshot(hub);

  const body = { ...hub.workos.settings, authkitUrl: 'https://other.example.com' };
  const response = await hub.owner('PUT', '/api/v1/integrations/workos', { body });

  assert.equal(response.status, 409);
  assert.equal(await snapshot(hub), before);
});
