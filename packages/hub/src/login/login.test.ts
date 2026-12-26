import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { type TestContext, test } from 'node:test';
import { API_KEY } from '../testing/fake-workos.ts';
import { startTestHub } from '../testing/start-test-hub.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
type TestResponse = Awaited<ReturnType<TestHub['owner']>>;

interface FixtureCookie {
  name: string;
  value: string;
}
interface LoginResult {
  started: TestResponse;
  target: URL;
  finished: TestResponse;
  cookie: string;
}
interface LoginFixture extends TestHub {
  login: (code?: string) => Promise<LoginResult>;
  cookieHeader: (cookies: FixtureCookie[]) => string;
}

async function setup(t: TestContext): Promise<LoginFixture> {
  const hub = await startTestHub(t);
  const cookieHeader = (cookies: FixtureCookie[]): string =>
    cookies
      .filter(({ value }) => value)
      .map(({ name, value }) => `${name}=${encodeURIComponent(value)}`)
      .join('; ');
  const login = async (code: string = 'good'): Promise<LoginResult> => {
    const started = await hub.visitor('GET', '/auth/login');
    const target = new URL(String(started.headers.location));
    const finished = await hub.visitor('GET', `/auth/callback?code=${code}&state=${target.searchParams.get('state')}`, {
      headers: { cookie: cookieHeader(started.cookies) },
    });
    return { started, target, finished, cookie: cookieHeader(finished.cookies) };
  };
  return { ...hub, login, cookieHeader };
}

test('the owner logs in with Google, uses the API and logs out', async (t) => {
  const { login, visitor, url, workos } = await setup(t);
  assert.equal((await visitor('GET', '/api/v1/relays')).status, 401);
  const { target, finished, cookie } = await login();
  assert.equal(target.searchParams.get('provider'), 'GoogleOAuth');
  assert.equal(target.searchParams.get('redirect_uri'), `${url}/auth/callback`);
  assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
  assert.doesNotMatch(decodeURIComponent(target.href), /owner@example\.com/i);
  assert.equal(finished.status, 302);
  const session = finished.cookies.find(({ name }) => name === '__Host-hub_session') as Record<string, unknown>;
  assert.deepEqual([session.httpOnly, session.secure, session.sameSite, session.path], [true, true, 'Lax', '/']);

  const headers = { cookie, origin: url };
  assert.equal((await visitor('GET', '/api/v1/session', { headers })).body.email, 'Owner@example.com');
  assert.equal((await visitor('GET', '/api/v1/relays', { headers })).status, 200);
  const created = await visitor('POST', '/api/v1/relays', { headers, body: { name: 'home' } });
  assert.equal(created.status, 201);
  const foreign = { cookie, origin: 'https://evil.example.com' };
  const refused = await visitor('POST', '/api/v1/relays', { headers: foreign, body: { name: 'evil' } });
  assert.deepEqual([refused.status, refused.body.code], [403, 'wrong_origin']);
  assert.equal((await visitor('POST', '/api/v1/relays', { headers: { cookie }, body: { name: 'x' } })).status, 403);
  const out = await visitor('DELETE', '/api/v1/session', { headers });
  assert.match(out.body.logoutUrl, /logout/);
  assert.equal(out.cookies[0]!.value, '');
  assert.ok(workos.state.requests.some(({ body }) => body.code_verifier));
});

test('only the owner can log in, also when another account gets the same email later', async (t) => {
  const { login, workos } = await setup(t);
  const owner = workos.state.user;
  workos.state.user = { id: 'user_other', email: 'other@example.com', email_verified: true };
  assert.equal((await login()).finished.body.code, 'not_the_owner');
  workos.state.user = { ...owner, email_verified: false };
  assert.equal((await login()).finished.body.code, 'not_the_owner');
  workos.state.user = owner;
  assert.equal((await login()).finished.status, 302);
  workos.state.user = { ...owner, id: 'user_new' };
  assert.equal((await login()).finished.body.code, 'not_the_owner');
});

test('a login answer works only in the browser that started it', async (t) => {
  const { login, visitor, cookieHeader } = await setup(t);
  const { started, target } = await login();
  const state = target.searchParams.get('state');
  const callback = (query: string, cookie: string = ''): Promise<TestResponse> =>
    visitor('GET', `/auth/callback?${query}`, { headers: { cookie } });
  assert.equal((await callback(`code=good&state=${state}`)).body.code, 'login_expired');
  assert.equal((await callback('code=good&state=wrong', cookieHeader(started.cookies))).body.code, 'login_expired');
  assert.equal((await callback('error=access_denied')).body.code, 'login_failed');
  assert.equal((await login('wrong')).finished.body.code, 'login_failed');
});

test('renews a session that expired, and refuses a changed cookie', async (t) => {
  const { login, visitor, workos } = await setup(t);
  workos.state.accessTokenSeconds = -10;
  const { cookie } = await login();
  workos.state.accessTokenSeconds = 300;
  const renewed = await visitor('GET', '/api/v1/session', { headers: { cookie } });
  assert.equal(renewed.status, 200);
  assert.ok(renewed.cookies.some(({ name, value }) => name === '__Host-hub_session' && value));
  // Every changed character inside the sealed data must be noticed.
  for (const position of [0.3, 0.5, 0.7].map((part) => Math.floor(cookie.length * part))) {
    const changed = cookie.slice(0, position) + (cookie[position] === 'A' ? 'B' : 'A') + cookie.slice(position + 1);
    assert.equal((await visitor('GET', '/api/v1/session', { headers: { cookie: changed } })).status, 401);
  }
});

test('changing a secret needs a login from the last minutes, and the secret never comes back', async (t) => {
  const { login, visitor, owner, url, workos, paths } = await setup(t);
  const body = workos.settings;
  const put = (cookie: string, input: object = body): Promise<TestResponse> =>
    visitor('PUT', '/api/v1/integrations/workos', { headers: { cookie, origin: url }, body: input });
  workos.state.authTime = Math.floor(Date.now() / 1000) - 3600;
  assert.equal((await put((await login()).cookie)).body.code, 'fresh_login_needed');
  workos.state.authTime = Math.floor(Date.now() / 1000);
  const { cookie } = await login();
  const saved = await put(cookie);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.settings.apiKey, '••••cdef');
  assert.ok(!JSON.stringify((await owner('GET', '/api/v1/integrations')).body).includes(API_KEY));
  for (const file of [paths.database, `${paths.database}-wal`]) {
    assert.ok(!(await readFile(file)).includes(API_KEY), file);
  }
  const wrong = await put(cookie, { ...body, apiKey: 'sk_wrong' });
  assert.deepEqual([wrong.status, wrong.body.code], [422, 'integration_test_failed']);
  assert.equal((await visitor('GET', '/api/v1/session', { headers: { cookie } })).status, 200, 'the old key stays');
});
