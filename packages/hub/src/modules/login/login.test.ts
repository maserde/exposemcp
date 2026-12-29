import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { API_KEY } from '@exposemcp/hub/testing/fake-workos.ts';
import { readTestAudit } from '@exposemcp/hub/testing/read-test-audit.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import type { HTTPMethods } from 'fastify';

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

/** Starts the test Hub and adds browser login and cookie helpers. */
async function setup(t: TestContext, options?: Parameters<typeof startTestHub>[1]): Promise<LoginFixture> {
  const hub = await startTestHub(t, options);
  /** Encodes cookie values in the same form the browser sends them. */
  const cookieHeader = (cookies: FixtureCookie[]): string =>
    cookies
      .filter(({ value }) => value)
      .map(({ name, value }) => `${name}=${encodeURIComponent(value)}`)
      .join('; ');
  /** Follows the login start and sends a callback using that browser attempt. */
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

test('the owner logs in with AuthKit, uses the API and logs out', async (t) => {
  const { login, visitor, url, workos } = await setup(t);
  assert.equal((await visitor('GET', '/api/v1/relays')).status, 401);
  const { target, finished, cookie } = await login();
  assert.equal(target.searchParams.get('provider'), 'authkit');
  assert.equal(target.searchParams.get('max_age'), '0');
  assert.equal(target.searchParams.has('login_hint'), false);
  assert.equal(target.searchParams.get('redirect_uri'), `${url}/auth/callback`);
  assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
  assert.doesNotMatch(decodeURIComponent(target.href), /owner@example\.com/i);
  assert.equal(finished.status, 302);
  const session = finished.cookies.find(({ name }) => name === '__Host-hub_session') as Record<string, unknown>;
  assert.deepEqual([session.httpOnly, session.secure, session.sameSite, session.path], [true, true, 'Lax', '/']);

  const headers = { cookie, origin: url };
  const read = await visitor('GET', '/api/v1/session', { headers });
  assert.deepEqual(read.body, {
    userId: 'user_owner',
    email: 'Owner@example.com',
    authenticatedAt: new Date(workos.state.authTime * 1000).toISOString(),
    role: 'owner',
    customRole: null,
    actions: [
      'activity.read',
      'api_keys.manage',
      'api_keys.read',
      'clients.manage',
      'clients.read',
      'integrations.read',
      'mcp_tool_groups.manage',
      'mcp_tool_groups.read',
      'mcps.configure',
      'mcps.manage',
      'mcps.read',
      'relays.manage',
      'relays.read',
      'roles.assign',
      'roles.manage',
      'roles.read',
      'users.manage',
      'users.read',
    ],
  });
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

test('the owner must verify the initial email and is recognized by ID on later logins', async (t) => {
  const { login, visitor, workos } = await setup(t);
  const owner = workos.state.user;
  workos.state.user = { id: 'user_other', email: 'other@example.com', email_verified: true };
  assert.equal((await login()).finished.body.code, 'login_not_allowed');
  workos.state.user = { ...owner, email_verified: false };
  assert.equal((await login()).finished.body.code, 'login_not_allowed');
  workos.state.user = owner;
  assert.equal((await login()).finished.status, 302);
  workos.state.user = { ...owner, id: 'user_new' };
  assert.equal((await login()).finished.body.code, 'login_not_allowed');
  workos.state.user = { ...owner, email: 'changed@example.com' };
  const { cookie } = await login();
  assert.equal((await visitor('GET', '/api/v1/session', { headers: { cookie } })).body.role, 'owner');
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

test('logs WorkOS verification errors without the pending token or email', async (t) => {
  const { events, login, workos } = await setup(t);
  workos.state.user = { id: 'user_unverified', email: 'unverified@example.com', email_verified: false };
  const { finished } = await login('verify-email');
  assert.deepEqual([finished.status, finished.body.code], [502, 'login_failed']);
  const log = events.find(({ event, requestId }) => event === 'login_failed' && requestId === finished.body.requestId);
  assert.deepEqual(log?.error, {
    type: 'Object',
    name: 'AuthenticationException',
    code: 'email_verification_required',
    message: 'Verify [Redacted] with [Redacted] before signing in',
    status: 400,
    requestID: 'request_verify_email',
  });
  assert.doesNotMatch(JSON.stringify(events), /pending_test_token|unverified@example\.com/i);
});

/** Makes a newly issued session due for a provider check without changing the sign-in time. */
async function expireLoginCheck(database: string): Promise<void> {
  const db = openDatabase(database);
  try {
    await db
      .updateTable('console_sessions')
      .set({ checked_at: new Date(Date.now() - 600_000).toISOString() })
      .execute();
  } finally {
    await db.destroy();
  }
}

test('checks a due session once without replacing its cookie and refuses a changed cookie', async (t) => {
  const { login, visitor, paths, workos } = await setup(t);
  const { cookie } = await login();
  await expireLoginCheck(paths.database);

  const renewed = await visitor('GET', '/api/v1/session', { headers: { cookie } });

  assert.equal(renewed.status, 200);
  assert.deepEqual(renewed.cookies, []);
  assert.equal((await visitor('GET', '/api/v1/session', { headers: { cookie } })).status, 200);

  const checks = workos.state.requests.filter(({ body }) => body.grant_type === 'refresh_token');
  assert.equal(checks.length, 1);

  // Every changed character inside the signed value must be noticed.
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

/** Adds a user through the local owner API and returns the list entry ID. */
async function addUser(owner: TestHub['owner'], email: string): Promise<string> {
  const groups = await owner('GET', '/api/v1/mcp-tool-groups');
  assert.equal(groups.status, 200);
  const group =
    groups.body.items[0] ?? (await owner('POST', '/api/v1/mcp-tool-groups', { body: { name: 'login-fixture' } })).body;
  const created = await owner('POST', '/api/v1/users', { body: { email, mcpToolGroupIds: [group.id] } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(typeof created.body.id, 'string');
  return created.body.id;
}

test('simultaneous listed logins link one account and later logins update only changed profile fields', async (t) => {
  const { login, owner, paths, visitor, workos, url } = await setup(t);
  const db = openDatabase(paths.database);
  t.after(() => db.destroy());
  const ownerAccount = workos.state.user;

  const id = await addUser(owner, 'listed@example.com');
  workos.state.authTime = Math.floor(Date.now() / 1000);
  workos.state.user = {
    id: 'user_listed',
    email: 'Listed@example.com',
    email_verified: true,
    first_name: 'Listed',
    last_name: 'Person',
    profile_picture_url: 'https://example.com/first.png',
  };

  const first = await Promise.all([login(), login()]);

  assert.deepEqual(
    first.map(({ finished }) => finished.status),
    [302, 302],
  );

  for (const { cookie, finished } of first) {
    const session = finished.cookies.find(({ name }) => name === '__Host-hub_session');
    assert.ok(session?.value);
    assert.deepEqual([session.httpOnly, session.secure, session.sameSite, session.path], [true, true, 'Lax', '/']);
    assert.equal(session.domain, undefined);
    assert.equal(session.maxAge, undefined);
    assert.equal(session.expires, undefined);

    const response = await visitor('GET', '/api/v1/session', { headers: { cookie } });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      userId: 'user_listed',
      email: 'Listed@example.com',
      authenticatedAt: new Date(workos.state.authTime * 1000).toISOString(),
      role: 'user',
      customRole: null,
      actions: [],
    });
  }

  const saved = await db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  assert.deepEqual(
    [saved.login_user_id, saved.email, saved.name, saved.picture_url],
    ['user_listed', 'listed@example.com', 'Listed Person', 'https://example.com/first.png'],
  );

  const settings = await db.selectFrom('settings').select('value').where('name', '=', 'hub').executeTakeFirstOrThrow();
  assert.equal(JSON.parse(settings.value).ownerUserId, null);

  assert.equal((await login()).finished.status, 302);
  assert.deepEqual(await db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow(), saved);

  workos.state.user = ownerAccount;
  assert.equal((await login()).finished.status, 302);
  workos.state.user = {
    id: 'user_listed',
    email: 'changed@example.com',
    email_verified: false,
    first_name: 'Changed',
    profile_picture_url: null,
  };
  const { cookie, finished } = await login();
  assert.equal(finished.status, 302);
  const profile = await owner('GET', `/api/v1/users/${id}`);
  assert.deepEqual(
    [profile.body.email, profile.body.name, profile.body.pictureUrl],
    ['listed@example.com', 'Changed', null],
  );
  const currentSettings = await db
    .selectFrom('settings')
    .select('value')
    .where('name', '=', 'hub')
    .executeTakeFirstOrThrow();
  assert.equal(JSON.parse(currentSettings.value).ownerUserId, 'user_owner');
  assert.equal(
    workos.state.requests.some(({ path }) => path.startsWith('GET /user_management/users/')),
    false,
  );

  const foreign = await visitor('DELETE', '/api/v1/session', { headers: { cookie, origin: 'https://example.com' } });
  assert.deepEqual([foreign.status, foreign.body.code], [403, 'wrong_origin']);
  const out = await visitor('DELETE', '/api/v1/session', { headers: { cookie, origin: url } });
  assert.equal(out.status, 200);
  assert.match(out.body.logoutUrl, /logout/);
  assert.equal(out.cookies[0]!.value, '');
});

test('unverified, unlisted and conflicting accounts receive the same refusal', async (t) => {
  const { events, login, owner, workos } = await setup(t);
  await addUser(owner, 'listed@example.com');
  for (const [email, verified, reason] of [
    ['missing@example.com', true, 'unlisted_email'],
    ['listed@example.com', false, 'unverified_email'],
  ] as const) {
    workos.state.user = { id: 'user_unlinked', email, email_verified: verified };
    const { finished } = await login();
    assert.deepEqual(
      [finished.status, finished.body.code, finished.body.detail],
      [403, 'login_not_allowed', 'This account is not on the users list. Ask the Hub owner for access.'],
    );
    const log = events.find(
      ({ requestId, event }) => requestId === finished.body.requestId && event === 'login_refused',
    );
    assert.equal(log?.reason, reason);
    assert.equal(log?.email, undefined);
  }
  workos.state.authTime = Math.floor(Date.now() / 1000);
  workos.state.user = { id: 'user_linked', email: 'listed@example.com', email_verified: true };
  assert.equal((await login()).finished.status, 302);
  workos.state.user = { ...workos.state.user, id: 'user_conflict' };
  const { finished } = await login();
  assert.deepEqual(
    [finished.status, finished.body.code, finished.body.detail],
    [403, 'login_not_allowed', 'This account is not on the users list. Ask the Hub owner for access.'],
  );
  assert.ok(
    events.some(
      ({ requestId, reason }) => requestId === finished.body.requestId && reason === 'linked_to_another_account',
    ),
  );
});

test('a removed or replaced entry refuses old console logins even after a provider check', async (t) => {
  const { login, owner, visitor, workos, paths } = await setup(t);
  const db = openDatabase(paths.database);
  t.after(() => db.destroy());

  const email = 'listed@example.com';
  const id = await addUser(owner, email);
  await db.updateTable('users').set({ created_at: '2026-01-01T00:00:00.950Z' }).where('id', '=', id).execute();
  workos.state.user = { id: 'user_listed', email, email_verified: true };
  workos.state.authTime = 1767225599;

  const staleFirstLogin = await login();

  assert.deepEqual(
    [staleFirstLogin.finished.status, staleFirstLogin.finished.body.code, staleFirstLogin.cookie],
    [403, 'login_not_allowed', ''],
  );
  assert.equal(
    (await db.selectFrom('users').select('login_user_id').where('id', '=', id).executeTakeFirstOrThrow()).login_user_id,
    null,
  );

  workos.state.authTime = 1767225600;
  const { cookie, finished } = await login();
  assert.equal(finished.status, 302);

  await expireLoginCheck(paths.database);
  const renewed = await visitor('GET', '/api/v1/session', { headers: { cookie } });

  assert.equal(renewed.body.role, 'user');
  assert.equal(renewed.body.authenticatedAt, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(renewed.cookies, []);

  /** Reuses the original cookie before and after the list entry changes. */
  const session = (): Promise<TestResponse> => visitor('GET', '/api/v1/session', { headers: { cookie } });
  assert.equal((await session()).status, 200);

  assert.equal((await owner('DELETE', `/api/v1/users/${id}`)).status, 204);
  assert.equal((await session()).status, 401);

  const readded = await addUser(owner, email);
  assert.notEqual(readded, id);
  assert.equal((await session()).status, 401);

  // An MCP client may link the new row before a fresh console login.
  await db
    .updateTable('users')
    .set({ login_user_id: 'user_listed', created_at: '2026-01-01T00:00:01.950Z' })
    .where('id', '=', readded)
    .execute();

  assert.equal((await session()).status, 401);

  const staleLinkedLogin = await login();
  assert.deepEqual(
    [staleLinkedLogin.finished.status, staleLinkedLogin.finished.body.code, staleLinkedLogin.cookie],
    [403, 'login_not_allowed', ''],
  );

  workos.state.authTime = 1767225601;
  const replacement = await login();
  assert.equal(replacement.finished.status, 302);
  assert.equal((await session()).status, 401);

  const current = { headers: { cookie: replacement.cookie } };
  assert.equal((await visitor('GET', '/api/v1/session', current)).body.role, 'user');

  await db.updateTable('users').set({ login_user_id: 'user_replacement' }).where('id', '=', readded).execute();
  assert.equal((await visitor('GET', '/api/v1/session', current)).status, 401);
});

test('every registered public-server management route checks its action before validation', async (t) => {
  const routes = new Map<string, { method: HTTPMethods; pattern: string; action: string | undefined }>();
  const expected = new Map([
    ['GET /api/v1/relays', 'relays.read'],
    ['POST /api/v1/relays', 'relays.manage'],
    ['GET /api/v1/relays/:relayId', 'relays.read'],
    ['DELETE /api/v1/relays/:relayId', 'relays.manage'],
    ['POST /api/v1/relays/:relayId/pairing-tokens', 'relays.manage'],
    ['POST /api/v1/hub-key-changes', 'owner_only'],
    ['GET /api/v1/mcps', 'mcps.read'],
    ['POST /api/v1/mcps', 'mcps.configure'],
    ['GET /api/v1/mcps/:mcpId', 'mcps.read'],
    ['PATCH /api/v1/mcps/:mcpId', 'mcps.manage'],
    ['DELETE /api/v1/mcps/:mcpId', 'mcps.manage'],
    ['GET /api/v1/mcps/:mcpId/configuration', 'mcps.configure'],
    ['PUT /api/v1/mcps/:mcpId/configuration', 'mcps.configure'],
    ['DELETE /api/v1/mcps/:mcpId/configuration', 'mcps.configure'],
    ['GET /api/v1/mcps/:mcpId/tools', 'mcps.read'],
    ['GET /api/v1/tools', 'mcps.read'],
    ['PATCH /api/v1/tools/:toolId', 'mcps.manage'],
    ['GET /api/v1/clients', 'clients.read'],
    ['GET /api/v1/clients/:credentialId', 'clients.read'],
    ['PATCH /api/v1/clients/:credentialId', 'clients.manage'],
    ['DELETE /api/v1/clients/:credentialId', 'clients.manage'],
    ['GET /api/v1/oauth-grants', 'clients.read'],
    ['GET /api/v1/oauth-grants/:credentialId', 'clients.read'],
    ['PATCH /api/v1/oauth-grants/:credentialId', 'clients.manage'],
    ['DELETE /api/v1/oauth-grants/:credentialId', 'clients.manage'],
    ['GET /api/v1/api-keys', 'api_keys.read'],
    ['POST /api/v1/api-keys', 'api_keys.manage'],
    ['GET /api/v1/api-keys/:credentialId', 'api_keys.read'],
    ['PATCH /api/v1/api-keys/:credentialId', 'api_keys.manage'],
    ['DELETE /api/v1/api-keys/:credentialId', 'api_keys.manage'],
    ['GET /api/v1/users', 'users.read'],
    ['POST /api/v1/users', 'users.manage'],
    ['GET /api/v1/users/:userId', 'users.read'],
    ['PATCH /api/v1/users/:userId', 'users.manage'],
    ['DELETE /api/v1/users/:userId', 'users.manage'],
    ['GET /api/v1/users/:userId/tools', 'users.read'],
    ['POST /api/v1/users/:userId/invitations', 'users.manage'],
    ['PUT /api/v1/users/:userId/role', 'roles.assign'],
    ['GET /api/v1/roles', 'roles.read'],
    ['GET /api/v1/roles/:roleId', 'roles.read'],
    ['POST /api/v1/roles', 'roles.manage'],
    ['PATCH /api/v1/roles/:roleId', 'roles.manage'],
    ['DELETE /api/v1/roles/:roleId', 'roles.manage'],
    ['GET /api/v1/mcp-tool-groups', 'mcp_tool_groups.read'],
    ['POST /api/v1/mcp-tool-groups', 'mcp_tool_groups.manage'],
    ['GET /api/v1/mcp-tool-groups/:mcpToolGroupId', 'mcp_tool_groups.read'],
    ['PATCH /api/v1/mcp-tool-groups/:mcpToolGroupId', 'mcp_tool_groups.manage'],
    ['DELETE /api/v1/mcp-tool-groups/:mcpToolGroupId', 'mcp_tool_groups.manage'],
    // "access group" is the old name of "MCP tool group" (BE-90).
    ['GET /api/v1/access-groups', 'mcp_tool_groups.read'],
    ['POST /api/v1/access-groups', 'mcp_tool_groups.manage'],
    ['GET /api/v1/access-groups/:mcpToolGroupId', 'mcp_tool_groups.read'],
    ['PATCH /api/v1/access-groups/:mcpToolGroupId', 'mcp_tool_groups.manage'],
    ['DELETE /api/v1/access-groups/:mcpToolGroupId', 'mcp_tool_groups.manage'],
    ['GET /api/v1/activity', 'activity.read'],
    ['GET /api/v1/integrations', 'integrations.read'],
    ['GET /api/v1/integrations/workos', 'integrations.read'],
    ['PUT /api/v1/integrations/workos', 'owner_only'],
    ['DELETE /api/v1/integrations/workos', 'owner_only'],
    ['GET /api/v1/integrations/keycloak', 'integrations.read'],
    ['PUT /api/v1/integrations/keycloak', 'owner_only'],
    ['DELETE /api/v1/integrations/keycloak', 'owner_only'],
    ['GET /api/v1/integrations/oidc', 'integrations.read'],
    ['PUT /api/v1/integrations/oidc', 'owner_only'],
    ['DELETE /api/v1/integrations/oidc', 'owner_only'],
    ['GET /api/v1/integrations/cloudflare', 'integrations.read'],
    ['PUT /api/v1/integrations/cloudflare', 'owner_only'],
    ['DELETE /api/v1/integrations/cloudflare', 'owner_only'],
    ['GET /api/v1/integrations/loki', 'integrations.read'],
    ['PUT /api/v1/integrations/loki', 'owner_only'],
    ['DELETE /api/v1/integrations/loki', 'owner_only'],
    ['GET /api/v1/public-addresses', 'integrations.read'],
    ['POST /api/v1/public-addresses/repairs', 'owner_only'],
    ['GET /api/v1/auto-approval', 'owner_only'],
    ['PUT /api/v1/auto-approval', 'owner_only'],
    ['DELETE /api/v1/auto-approval', 'owner_only'],
    ['GET /api/v1/openapi.json', 'owner_only'],
  ]);

  for (const [key, action] of [...expected]) {
    if (key.startsWith('GET ')) {
      expected.set(`HEAD ${key.slice(4)}`, action);
    }
  }

  const { login, owner, visitor, workos, url, paths } = await setup(t, {
    onPublicRoute: (route) => {
      for (const method of [route.method].flat()) {
        routes.set(`${method} ${route.url}`, { method, pattern: route.url, action: route.config?.action });
      }

      if ([route.method].flat().some((method) => expected.has(`${method} ${route.url}`))) {
        // Stop after authorization, before parsing or invoking any management service.
        route.onRequest = async (_request, reply) => {
          await reply.code(418).send();
        };
      }
    },
  });

  assert.ok(routes.has('POST /api/v1/users/:userId/invitations'));

  // Only intentional public and shared routes (including their Fastify-generated HEAD routes).
  const exceptions = new Set([
    'GET /health',
    'HEAD /health',
    'GET /mcp',
    'HEAD /mcp',
    'POST /mcp',
    'DELETE /mcp',
    'GET /.well-known/oauth-protected-resource',
    'HEAD /.well-known/oauth-protected-resource',
    'GET /.well-known/oauth-protected-resource/mcp',
    'HEAD /.well-known/oauth-protected-resource/mcp',
    'GET /.well-known/oauth-authorization-server',
    'HEAD /.well-known/oauth-authorization-server',
    'GET /.well-known/oauth-authorization-server/mcp',
    'HEAD /.well-known/oauth-authorization-server/mcp',
    'GET /api/v1/relay-connection',
    'HEAD /api/v1/relay-connection',
    'POST /api/v1/pairings',
    'PUT /api/v1/relays/:relayId/public-key',
    'GET /oauth/authorize',
    'HEAD /oauth/authorize',
    'GET /oauth/authorize/:uid',
    'HEAD /oauth/authorize/:uid',
    'GET /oauth/jwks',
    'HEAD /oauth/jwks',
    'GET /oauth/login/:uid',
    'HEAD /oauth/login/:uid',
    'GET /oauth/login/:uid/consent',
    'HEAD /oauth/login/:uid/consent',
    'POST /oauth/token',
    'POST /oauth/revoke',
    'POST /oauth/register',
    'POST /oauth/login/:uid/consent',
    'GET /auth/login',
    'HEAD /auth/login',
    'GET /auth/callback',
    'HEAD /auth/callback',
    'GET /api/v1/session',
    'HEAD /api/v1/session',
    'DELETE /api/v1/session',
    'GET /api/v1/me',
    'HEAD /api/v1/me',
    'GET /api/v1/me/mcps',
    'HEAD /api/v1/me/mcps',
    'GET /api/v1/me/clients',
    'HEAD /api/v1/me/clients',
    'DELETE /api/v1/me/clients/:clientId',
  ]);
  assert.deepEqual(
    [...exceptions].filter((route) => !routes.has(route)),
    [],
    'missing known public or shared routes',
  );

  const actual = new Map(
    [...routes].filter(([key]) => !exceptions.has(key)).map(([key, route]) => [key, route.action]),
  );
  assert.deepEqual(actual, expected);

  const ownerLogin = await login();
  assert.equal(ownerLogin.finished.status, 302);

  const id = await addUser(owner, 'listed@example.com');
  const db = openDatabase(paths.database);
  t.after(() => db.destroy());
  await db.updateTable('users').set({ created_at: '2026-01-01T00:00:00.000Z' }).where('id', '=', id).execute();
  workos.state.user = { id: 'user_listed', email: 'listed@example.com', email_verified: true };
  workos.state.authTime = 1767225600;

  const { cookie, finished } = await login();
  assert.equal(finished.status, 302);

  const headers = { cookie, origin: url };
  let count = 0;
  let heads = 0;
  for (const [key, { method, pattern }] of routes) {
    if (exceptions.has(key)) {
      continue;
    }

    const path = pattern.replace(/:\w+|\*/g, 'fixture');
    const action = expected.get(key);
    const body = ['POST', 'PATCH', 'PUT'].includes(method) ? { unexpected: true } : undefined;

    const [response, anonymous] = await Promise.all([
      visitor(method, path, { headers, body }),
      visitor(method, path, { headers: { origin: 'https://foreign.example.com' }, body }),
    ]);

    assert.equal(response.status, 403, key);
    assert.equal(anonymous.status, 401, key);
    if (method === 'HEAD') {
      assert.equal(response.body, '', key);
      assert.equal(anonymous.body, '', key);
      heads++;
    } else {
      assert.equal(response.body.code, action === 'owner_only' ? 'owner_required' : 'action_required', key);
      if (action !== 'owner_only') {
        assert.equal(response.body.detail, `This route requires the ${action} action.`, key);
      }

      assert.equal(anonymous.body.code, 'unauthenticated', key);
    }

    count++;
  }

  const wrongOrigin = await visitor('POST', '/api/v1/relays', {
    headers: { cookie, origin: 'https://foreign.example.com' },
    body: { unexpected: true },
  });
  assert.deepEqual([wrongOrigin.status, wrongOrigin.body.code], [403, 'wrong_origin']);

  for (const [key, { method, pattern }] of routes) {
    if (!exceptions.has(key)) {
      const response = await visitor(method, pattern.replace(/:\w+|\*/g, 'fixture'), {
        headers: { cookie: ownerLogin.cookie, origin: url },
      });
      assert.equal(response.status, 418, key);
    }
  }

  assert.ok(count > 0);
  t.diagnostic(`Checked ${count} management routes (${heads} HEAD responses have no body).`);
});

test('management changes record the console owner identity but not the local CLI identity', async (t) => {
  const { login, owner, paths, url, visitor } = await setup(t);
  const { cookie, finished } = await login();
  assert.equal(finished.status, 302);
  const headers = { cookie, origin: url };
  const consoleChange = await visitor('POST', '/api/v1/relays', { headers, body: { name: 'console-relay' } });
  const localChange = await owner('POST', '/api/v1/relays', { body: { name: 'local-relay' } });
  assert.equal(consoleChange.status, 201);
  assert.equal(localChange.status, 201);
  assert.equal((await visitor('HEAD', '/api/v1/relays', { headers })).status, 200);
  const changes = (await readTestAudit(paths.logs)).filter(({ event }) => event === 'owner_change');
  assert.deepEqual(
    changes.map(({ actor, actorId, actorEmail, resourceId }) => [actor, actorId, actorEmail, resourceId]),
    [
      ['owner', 'user_owner', 'Owner@example.com', consoleChange.body.id],
      ['local_cli', null, null, localChange.body.id],
    ],
  );
});

test('the owner remains the owner when their WorkOS ID is also in the users list', async (t) => {
  const { login, owner, paths, visitor } = await setup(t);
  const db = openDatabase(paths.database);
  t.after(() => db.destroy());
  const id = await addUser(owner, 'old-address@example.com');
  await db.updateTable('users').set({ login_user_id: 'user_owner' }).where('id', '=', id).execute();

  const { cookie, finished } = await login();

  assert.equal(finished.status, 302);
  const headers = { cookie };
  assert.equal((await visitor('GET', '/api/v1/session', { headers })).body.role, 'owner');
  assert.equal((await visitor('GET', '/api/v1/relays', { headers })).status, 200);
});

test('console linking clears legacy app grants once, but profile updates leave grants alone', async (t) => {
  const { connectRelay, login, owner, paths, workos } = await setup(t);
  const db = openDatabase(paths.database);
  t.after(() => db.destroy());
  await addUser(owner, 'listed@example.com');
  await connectRelay('fixture', [online('files', ['read'])]);
  const mcp = await db.selectFrom('mcps').select('id').executeTakeFirstOrThrow();
  const tool = await db.selectFrom('tools').select('id').executeTakeFirstOrThrow();
  const credentialId = 'crd_legacy';
  const now = new Date().toISOString();
  await db
    .insertInto('credentials')
    .values({
      id: credentialId,
      type: 'oauth_grant',
      status: 'active',
      name: 'legacy',
      user_id: 'user_listed',
      user_email: 'old-address@example.com',
      client_id: 'client_legacy',
      created_at: now,
      updated_at: now,
    })
    .execute();
  const mcpGrant = { credential_id: credentialId, mcp_id: mcp.id, include_future_tools: 0 };
  const toolGrant = { credential_id: credentialId, tool_id: tool.id };
  await db.insertInto('credential_mcps').values(mcpGrant).execute();
  await db.insertInto('credential_tools').values(toolGrant).execute();
  workos.state.authTime = Math.floor(Date.now() / 1000);
  workos.state.user = { id: 'user_listed', email: 'listed@example.com', email_verified: true };
  assert.equal((await login()).finished.status, 302);
  const savedMcps = db.selectFrom('credential_mcps').selectAll().where('credential_id', '=', credentialId);
  const savedTools = db.selectFrom('credential_tools').selectAll().where('credential_id', '=', credentialId);
  assert.deepEqual(await savedMcps.execute(), []);
  assert.deepEqual(await savedTools.execute(), []);
  await db.insertInto('credential_mcps').values(mcpGrant).execute();
  await db.insertInto('credential_tools').values(toolGrant).execute();
  workos.state.user = { ...workos.state.user, first_name: 'Updated' };
  assert.equal((await login()).finished.status, 302);
  assert.deepEqual(await savedMcps.execute(), [mcpGrant]);
  assert.deepEqual(await savedTools.execute(), [toolGrant]);
});
