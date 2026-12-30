import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Browser, clientRedirectUri, locationOf, startOAuthTestHub } from '@exposemcp/hub/testing/oauth-browser.ts';
import { decodeJwt } from 'jose';

/** Opens a second tab with independent PKCE state but the same browser cookies. */
async function newTab(browser: Browser): Promise<Browser> {
  const tab = new Browser(browser.hub, browser.jar);
  assert.equal((await tab.register()).status, 201);

  return tab;
}

/** Starts with a registered client on an exposed MCP. */
async function registeredBrowser(t: TestContext): Promise<Browser> {
  const browser = new Browser(await startOAuthTestHub(t));
  assert.equal((await browser.register()).status, 201);

  return browser;
}

test('same-origin preserves the browser Origin on consent POST', async (t) => {
  const browser = await registeredBrowser(t);
  const path = await browser.login();

  const response = await browser.visit(path);

  // Chromium sends Origin: null for a form under no-referrer, even when posting to the same origin.
  assert.equal(response.headers.get('referrer-policy'), 'same-origin');
  assert.equal((await browser.decide(path, 'allow', 'null')).status, 403);
  assert.equal((await browser.exchange(path)).status, 200);
});

test('a second person in one browser receives their own tokens', async (t) => {
  const browser = await registeredBrowser(t);
  const first = await browser.exchange(await browser.login());

  assert.equal(decodeJwt(first.access_token).sub, 'user_owner');

  const [files] = (await browser.hub.owner('GET', '/api/v1/mcps')).body.items;
  const body = { email: 'second@example.com', mcpIds: [files.id] };
  assert.equal((await browser.hub.owner('POST', '/api/v1/users', { body })).status, 201);
  browser.hub.workos.state.user = { id: 'user_second', email: 'second@example.com', email_verified: true };
  const second = await browser.exchange(await browser.login());

  assert.equal(decodeJwt(second.access_token).sub, 'user_second');
  assert.equal(decodeJwt(second.id_token).sub, 'user_second');
});

for (const prior of [false, true]) {
  test(`reverse tab completion ${prior ? 'after a prior login' : 'in a fresh browser'}`, async (t) => {
    const first = await registeredBrowser(t);
    if (prior) {
      assert.equal((await first.exchange(await first.login())).status, 200);
    }

    const second = await newTab(first);
    const firstPath = await first.login();
    const secondPath = await second.login();

    assert.equal((await second.exchange(secondPath)).status, 200);
    assert.equal((await first.exchange(firstPath)).status, 200);
  });
}

test('pending tabs inherit no earlier library session', async (t) => {
  const first = await registeredBrowser(t);
  assert.equal((await first.exchange(await first.login())).status, 200);

  const second = await newTab(first);
  const firstPath = await first.login();
  const secondPath = await second.login();
  const { provider } = await first.hub.hub.oauth.current();

  for (const path of [secondPath, firstPath]) {
    const uid = new URL(path, first.hub.url).pathname.split('/').at(-2)!;
    const interaction = await provider.Interaction.find(uid);
    assert.ok(interaction);
    assert.equal(Boolean(interaction.session?.uid), false, 'an earlier session was loaded');
  }
});

test('overlapping provider callbacks keep separate attempt cookies', async (t) => {
  const first = await registeredBrowser(t);
  const second = await newTab(first);
  const firstState = await first.startLogin();
  const secondState = await second.startLogin();

  assert.equal((await second.exchange(await second.finishLogin(secondState))).status, 200);
  assert.equal((await first.exchange(await first.finishLogin(firstState))).status, 200);
});

test('provider cancellation returns access_denied to the initiating app', async (t) => {
  const browser = await registeredBrowser(t);
  const state = await browser.startLogin();
  const query = new URLSearchParams({ state, error: 'access_denied' });

  const callback = await browser.visit(`/auth/callback?${query}`);
  const resumed = await browser.visit(locationOf(callback));
  const destination = new URL(locationOf(resumed));

  assert.equal(destination.href.split('?')[0], clientRedirectUri);
  assert.equal(destination.searchParams.get('state'), 'client-state');
  assert.equal(destination.searchParams.get('error'), 'access_denied');
  assert.equal(destination.searchParams.has('code'), false);
});

/** Counts only Hub login attempts, not library interaction or resume cookies. */
function attemptCount(browser: Browser): number {
  return [...browser.jar.keys()].filter((name) => name.startsWith('/:__Host-oauth-attempt-')).length;
}

test('cancelling one provider attempt leaves the other tab signed in to its own interaction', async (t) => {
  const first = await registeredBrowser(t);
  const second = await newTab(first);
  const firstState = await first.startLogin();
  const secondState = await second.startLogin();

  assert.equal(attemptCount(first), 2);

  const query = new URLSearchParams({ state: secondState, error: 'access_denied' });
  const callback = await second.visit(`/auth/callback?${query}`);
  const resumed = await second.visit(locationOf(callback));

  assert.equal(new URL(locationOf(resumed)).searchParams.get('error'), 'access_denied');
  assert.equal(attemptCount(first), 1);

  const path = await first.finishLogin(firstState);
  assert.equal(attemptCount(first), 0);
  assert.equal((await first.exchange(path)).status, 200);
});

/** Substitutes only the remote metadata response, leaving library validation intact. */
function metadataClient(t: TestContext, browser: Browser, uri: string, grantTypes?: string[]): void {
  const original = globalThis.fetch;
  browser.client = 'https://client.example.com/oauth.json';
  browser.uri = uri;

  t.mock.method(
    globalThis,
    'fetch',
    async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
      if (String(input) !== browser.client) {
        return original(input, init);
      }

      return Response.json({
        client_id: browser.client,
        client_name: 'Example',
        redirect_uris: [uri],
        grant_types: grantTypes,
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      });
    },
  );
}

for (const source of ['registration', 'metadata']) {
  for (const explicit of [false, true]) {
    test(`${source} ${explicit ? 'respects code-only grants' : 'defaults to refresh support'}`, async (t) => {
      const browser = new Browser(await startOAuthTestHub(t));
      const grants = explicit ? ['authorization_code'] : undefined;
      if (source === 'registration') {
        assert.equal((await browser.register(clientRedirectUri, 'Example', '192.0.2.1', grants ?? null)).status, 201);
      } else {
        metadataClient(t, browser, clientRedirectUri, grants);
      }

      const result = await browser.exchange(await browser.login());

      assert.equal(result.status, 200);
      assert.equal(Boolean(result.refresh_token), !explicit);
    });
  }

  test(`${source} rejects remote HTTP redirects`, async (t) => {
    const browser = new Browser(await startOAuthTestHub(t));
    const uri = 'http://evil.example.com/cb';
    if (source === 'registration') {
      const response = await browser.register(uri);
      assert.equal(response.error, 'invalid_redirect_uri');
      assert.equal(response.status, 400);
      return;
    }

    metadataClient(t, browser, uri);
    const response = await browser.authorize();

    assert.equal(response.headers.has('location'), false);
    assert.match(await response.text(), /invalid_redirect_uri/);
  });
}

test('registration permits HTTP on the full loopback range', async (t) => {
  const browser = new Browser(await startOAuthTestHub(t));

  for (const hostname of ['localhost', '127.0.0.1', '127.42.1.9', '[::1]']) {
    assert.equal((await browser.register(`http://${hostname}:51234/cb`)).status, 201, hostname);
  }
});
