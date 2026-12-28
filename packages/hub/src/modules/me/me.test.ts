import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { readTestAudit } from '@exposemcp/hub/testing/read-test-audit.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';

type Hub = Awaited<ReturnType<typeof startTestHub>>;
type Response = Awaited<ReturnType<Hub['visitor']>>;
interface Person {
  email: string;
  listedId: string;
  headers: { cookie: string; origin: string };
  userId: string;
}
interface Fixture extends Hub {
  reports: Awaited<ReturnType<Hub['expose']>>;
  addPerson: (name: string) => Promise<Person>;
  requestClient: (person: Person, clientId?: string, iat?: number) => Promise<Response>;
}

/** Encodes the session cookie from an AuthKit callback response. */
function sessionCookie(response: Response): string {
  const cookie = response.cookies.find(({ name }) => name === '__Host-hub_session');
  assert.ok(cookie);
  return `${cookie.name}=${encodeURIComponent(cookie.value)}`;
}

/** Starts a real Hub with direct, inherited, and hidden fixtures for a listed person. */
async function setup(t: TestContext): Promise<Fixture> {
  const hub = await startTestHub(t);
  const { owner, workos } = hub;
  await hub.connectRelay('home', [
    online('reports', ['read', 'write']),
    online('grouped', ['read']),
    online('hidden', ['read']),
    online('future', []),
  ]);
  const reports = await hub.expose('reports');
  const grouped = await hub.expose('grouped');
  const future = await hub.expose('future');
  const { items } = (await owner('GET', '/api/v1/mcps')).body;
  const hidden = items.find(({ name }: { name: string }) => name === 'hidden');
  const parallelTools = await owner('GET', `/api/v1/mcps/${reports.id}/tools`);
  const read = parallelTools.body.items.find(({ name }: { name: string }) => name === 'read');
  const group = await owner('POST', '/api/v1/mcp-tool-groups', {
    body: { name: 'grouped-access', access: [{ mcpId: grouped.id }] },
  });
  assert.equal(group.status, 201);
  return {
    ...hub,
    reports,
    /** Lists a person and obtains a browser session for their account. */
    addPerson: async (name: string): Promise<Person> => {
      const email = `${name}@example.com`;
      const userId = `user_${name}`;
      const created = await owner('POST', '/api/v1/users', {
        body: {
          email,
          mcpToolGroupIds: [group.body.id],
          access: [
            { mcpId: reports.id, toolIds: [read.id] },
            { mcpId: hidden.id },
            { mcpId: future.id, includeFutureTools: true },
          ],
        },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      workos.state.user = { id: userId, email, email_verified: true, first_name: 'Listed', last_name: 'Person' };
      workos.state.authTime = Math.floor(Date.now() / 1000);
      const signedIn = await hub.logIn();
      assert.equal(signedIn.status, 302);
      return {
        email,
        userId,
        listedId: created.body.id,
        headers: { cookie: sessionCookie(signedIn), origin: hub.url },
      };
    },
    /** Sends a normal MCP request for a fixture account and optional token issue time. */
    requestClient: async (person: Person, clientId: string = 'client_claude', iat?: number): Promise<Response> => {
      const token = await workos.mcpToken(reports.hostname, {
        sub: person.userId,
        client_id: clientId,
        ...(iat === undefined ? {} : { iat }),
      });
      return hub.mcp(reports.hostname, token, 'tools/list');
    },
  };
}

/** Reads the first client ID from the person's private list. */
async function clientId(hub: Fixture, person: Person): Promise<string> {
  const clients = await hub.visitor('GET', '/api/v1/me/clients', { headers: person.headers });
  assert.equal(clients.status, 200);
  assert.equal(typeof clients.body.items[0]?.id, 'string');
  return clients.body.items[0].id;
}

test('me lists only the signed-in person, permitted MCPs, and their own clients', async (t) => {
  const h = await setup(t);
  const { visitor, owner, workos, logIn } = h;
  const first = await h.addPerson('first');
  const second = await h.addPerson('second');
  assert.equal((await h.requestClient(first)).status, 200);
  assert.equal((await h.requestClient(second)).status, 200);
  const profile = await visitor('GET', '/api/v1/me', { headers: first.headers });
  const own = (await owner('GET', `/api/v1/users/${first.listedId}`)).body;
  assert.deepEqual(profile.body, {
    id: first.listedId,
    email: first.email,
    name: 'Listed Person',
    pictureUrl: null,
    createdAt: own.createdAt,
  });
  assert.equal((await visitor('GET', '/api/v1/session', { headers: first.headers })).body.listedUserId, undefined);
  const mcps = (await visitor('GET', '/api/v1/me/mcps', { headers: first.headers })).body;
  assert.deepEqual(
    mcps.items.map(({ name, tools }: { name: string; tools: { name: string }[] }) => [
      name,
      tools.map(({ name }) => name),
    ]),
    [
      ['future', []],
      ['grouped', ['read']],
      ['reports', ['read']],
    ],
  );
  for (const item of mcps.items) {
    const full = (await owner('GET', `/api/v1/mcps/${item.id}`)).body;
    assert.deepEqual(item, { id: full.id, name: full.name, url: full.url, status: full.status, tools: item.tools });
    assert.ok(item.tools.every((tool: object) => Object.keys(tool).sort().join(',') === 'id,name'));
  }
  const page = (await visitor('GET', '/api/v1/me/mcps?limit=1', { headers: first.headers })).body;
  assert.equal(page.items.length, 1);
  assert.equal(typeof page.nextCursor, 'string');
  const next = (
    await visitor('GET', `/api/v1/me/mcps?limit=2&cursor=${encodeURIComponent(page.nextCursor)}`, {
      headers: first.headers,
    })
  ).body;
  assert.deepEqual(next, { items: mcps.items.slice(1), nextCursor: null });
  const id = await clientId(h, first);
  assert.notEqual(id, await clientId(h, second));
  const clients = (await visitor('GET', '/api/v1/me/clients', { headers: first.headers })).body;
  assert.equal(clients.items.length, 1);
  assert.deepEqual(Object.keys(clients.items[0]).sort(), ['createdAt', 'id', 'lastUsedAt', 'name', 'status']);
  const key = await owner('POST', '/api/v1/api-keys', {
    body: { name: 'fixture', expiresAt: '2031-01-01T00:00:00.000Z', access: [{ mcpId: h.reports.id }] },
  });
  assert.equal(key.status, 201);
  const before = workos.state.requests.filter(({ path }) => path.includes('/authorized_applications')).length;
  const foreign = await visitor('DELETE', `/api/v1/me/clients/${id}`, { headers: second.headers });
  const unknown = await visitor('DELETE', '/api/v1/me/clients/missing', { headers: second.headers });
  const keyAsClient = await visitor('DELETE', `/api/v1/me/clients/${key.body.id}`, { headers: first.headers });
  assert.deepEqual(
    [keyAsClient.status, keyAsClient.body.code, keyAsClient.body.detail],
    [404, unknown.body.code, unknown.body.detail],
  );
  assert.deepEqual(
    [foreign.status, foreign.body.code, foreign.body.detail],
    [404, unknown.body.code, unknown.body.detail],
  );
  assert.equal(workos.state.requests.filter(({ path }) => path.includes('/authorized_applications')).length, before);
  assert.deepEqual(
    [(await visitor('GET', '/api/v1/me')).status, (await visitor('GET', '/api/v1/me/clients')).status],
    [401, 401],
  );
  const wrong = await visitor('DELETE', `/api/v1/me/clients/${id}`, {
    headers: { ...first.headers, origin: 'https://example.com' },
  });
  assert.deepEqual([wrong.status, wrong.body.code], [403, 'wrong_origin']);
  workos.state.user = { id: 'user_owner', email: 'owner@example.com', email_verified: true };
  const ownerCookie = sessionCookie(await logIn());
  const denied = await visitor('GET', '/api/v1/me', { headers: { cookie: ownerCookie } });
  assert.deepEqual([denied.status, denied.body.code], [403, 'user_required']);
});

test('disconnect revokes all matching pages at WorkOS and keeps rejecting old logins after reconnection', async (t) => {
  const h = await setup(t);
  const { visitor, owner, workos, paths } = h;
  const person = await h.addPerson('first');
  const old = Math.floor(Date.now() / 1000) - 10;
  assert.equal((await h.requestClient(person, 'client_claude', old)).status, 200);
  const id = await clientId(h, person);
  assert.equal((await owner('PATCH', `/api/v1/clients/${id}`, { body: { rememberApp: true } })).status, 200);
  const app = workos.state.apps[0]!;
  workos.state.apps.push({ ...app, client_id: 'client_remembered' }, { ...app, client_id: 'client_reissued' });
  assert.equal((await h.requestClient(person, 'client_remembered', old)).status, 200);
  workos.state.pageSize = 1;
  workos.state.authorizedApps.push(
    { userId: person.userId, id: 'auth_one', applicationId: 'app_one', clientId: 'client_claude' },
    { userId: person.userId, id: 'auth_unrelated', applicationId: 'app_unrelated', clientId: 'client_unrelated' },
    { userId: person.userId, id: 'auth_two', applicationId: 'app_two', clientId: 'client_remembered' },
    { userId: 'user_other', id: 'auth_other', applicationId: 'app_other', clientId: 'client_claude' },
  );
  const path = `/api/v1/me/clients/${id}`;
  const disconnected = await visitor('DELETE', path, { headers: person.headers });
  assert.equal(disconnected.status, 204);
  assert.deepEqual(
    workos.state.authorizedApps.map(({ id }) => id),
    ['auth_unrelated', 'auth_other'],
  );
  assert.deepEqual(
    workos.state.requests
      .filter(({ path }) => path.startsWith('DELETE') && path.includes('/authorized_applications'))
      .map(({ path }) => path),
    [
      'DELETE /user_management/users/user_first/authorized_applications/app_one',
      'DELETE /user_management/users/user_first/authorized_applications/app_two',
    ],
  );
  const saved = (await owner('GET', `/api/v1/clients/${id}`)).body;
  assert.deepEqual([saved.status, saved.rememberApp], ['active', true]);
  assert.equal(typeof saved.disconnectedAt, 'string');
  assert.deepEqual((await visitor('GET', '/api/v1/me/clients', { headers: person.headers })).body.items, []);
  assert.equal((await visitor('DELETE', path, { headers: person.headers })).status, 404);
  const same = Math.floor(Date.parse(saved.disconnectedAt) / 1000);
  for (const [registration, issued] of [
    ['client_claude', old],
    ['client_remembered', same],
    ['client_reissued', old],
  ] as const) {
    const denied = await h.requestClient(person, registration, issued);
    assert.deepEqual([denied.status, denied.body.code], [401, 'unauthenticated']);
  }
  const missingIat = await workos.mcpToken(h.reports.hostname, { sub: person.userId, iat: undefined });
  assert.equal((await h.mcp(h.reports.hostname, missingIat, 'tools/list')).status, 401);
  await waitFor(() => Math.floor(Date.now() / 1000) > same);
  assert.equal((await h.requestClient(person, 'client_reissued')).status, 200);
  assert.equal(await clientId(h, person), id);
  assert.equal((await h.requestClient(person, 'client_claude', old)).status, 401);
  const reconnected = (await owner('GET', `/api/v1/clients/${id}`)).body;
  assert.equal(reconnected.disconnectedAt, saved.disconnectedAt);
  assert.ok(reconnected.lastUsedAt > saved.disconnectedAt);
  const rows = (await readTestAudit(paths.logs)).filter(({ event }) => event === 'client_disconnected');
  assert.deepEqual(
    rows.map(({ actor, resourceId, details }) => [actor, resourceId, details]),
    [['user', id, { listedUserId: person.listedId }]],
  );
});

test('WorkOS failure leaves local access in place, retry can finish, and an owner block wins', async (t) => {
  const h = await setup(t);
  const person = await h.addPerson('first');
  assert.equal((await h.requestClient(person)).status, 200);
  const id = await clientId(h, person);
  const { owner, visitor, workos } = h;
  const path = `/api/v1/me/clients/${id}`;
  const db = openDatabase(h.paths.database);
  t.after(() => db.destroy());
  await db
    .insertInto('credential_clients')
    .values({ credential_id: id, user_id: person.userId, client_id: 'client_second' })
    .execute();
  workos.state.authorizedApps.push(
    { userId: person.userId, id: 'auth_one', applicationId: 'app_one', clientId: 'client_claude' },
    { userId: person.userId, id: 'auth_two', applicationId: 'app_two', clientId: 'client_second' },
  );
  workos.state.online = false;
  const offline = await visitor('DELETE', path, { headers: person.headers });
  workos.state.online = true;
  assert.deepEqual([offline.status, offline.body.code], [503, 'integration_unavailable']);
  assert.equal((await owner('GET', `/api/v1/clients/${id}`)).body.disconnectedAt, null);
  workos.state.beforeAuthorizedDelete = async (id: string): Promise<number | undefined> =>
    id === 'app_two' ? 500 : undefined;
  const failed = await visitor('DELETE', path, { headers: person.headers });
  assert.deepEqual([failed.status, failed.body.code], [503, 'integration_unavailable']);
  assert.deepEqual(
    workos.state.authorizedApps.map(({ id }) => id),
    ['auth_two'],
  );
  workos.state.beforeAuthorizedDelete = null;
  assert.equal((await h.requestClient(person)).status, 200);
  assert.equal((await visitor('DELETE', path, { headers: person.headers })).status, 204);
  assert.deepEqual(workos.state.authorizedApps, []);
  assert.equal((await owner('PATCH', `/api/v1/clients/${id}`, { body: { status: 'revoked' } })).status, 200);
  const blocked = await visitor('DELETE', path, { headers: person.headers });
  assert.deepEqual([blocked.status, blocked.body.code], [409, 'client_blocked']);
  assert.equal((await h.requestClient(person, 'client_claude', Math.floor(Date.now() / 1000) + 1)).status, 403);
});

test('racing disconnects produce one cutoff and one audit, and a concurrent owner block wins', async (t) => {
  const h = await setup(t);
  const { visitor, workos, owner, paths } = h;
  const person = await h.addPerson('first');
  assert.equal((await h.requestClient(person)).status, 200);
  const id = await clientId(h, person);
  const path = `/api/v1/me/clients/${id}`;
  workos.state.authorizedApps.push({
    userId: person.userId,
    id: 'auth_race',
    applicationId: 'app_race',
    clientId: 'client_claude',
  });
  const both = Promise.withResolvers<void>();
  let attempts = 0;
  workos.state.beforeAuthorizedDelete = async (): Promise<undefined> => {
    if (++attempts === 2) {
      both.resolve();
    }
    await both.promise;
    return undefined;
  };
  const results = await Promise.all([
    visitor('DELETE', path, { headers: person.headers }),
    visitor('DELETE', path, { headers: person.headers }),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [204, 404]);
  assert.equal((await readTestAudit(paths.logs)).filter(({ event }) => event === 'client_disconnected').length, 1);
  const stamp = (await owner('GET', `/api/v1/clients/${id}`)).body.disconnectedAt;
  await waitFor(() => Math.floor(Date.now() / 1000) > Math.floor(Date.parse(stamp) / 1000));
  assert.equal((await h.requestClient(person)).status, 200);
  workos.state.authorizedApps.push({
    userId: person.userId,
    id: 'auth_block',
    applicationId: 'app_block',
    clientId: 'client_claude',
  });
  workos.state.beforeAuthorizedDelete = async (): Promise<undefined> => {
    assert.equal((await owner('PATCH', `/api/v1/clients/${id}`, { body: { status: 'revoked' } })).status, 200);
    return undefined;
  };
  const blocked = await visitor('DELETE', path, { headers: person.headers });
  assert.deepEqual([blocked.status, blocked.body.code], [409, 'client_blocked']);
  const current = (await owner('GET', `/api/v1/clients/${id}`)).body;
  assert.deepEqual([current.status, current.disconnectedAt], ['revoked', stamp]);
});

test('a removed user and missing WorkOS settings cannot commit a disconnect', async (t) => {
  const h = await setup(t);
  const { visitor, workos, owner } = h;
  const person = await h.addPerson('first');
  assert.equal((await h.requestClient(person)).status, 200);
  const id = await clientId(h, person);
  const path = `/api/v1/me/clients/${id}`;
  assert.equal((await owner('DELETE', '/api/v1/integrations/workos')).status, 204);
  const missing = await visitor('DELETE', path, { headers: person.headers });
  assert.deepEqual([missing.status, missing.body.code], [503, 'setup_needed']);
  assert.equal((await owner('GET', `/api/v1/clients/${id}`)).body.disconnectedAt, null);
  assert.equal((await owner('PUT', '/api/v1/integrations/workos', { body: workos.settings })).status, 200);
  workos.state.authorizedApps.push({
    userId: person.userId,
    id: 'auth_remove',
    applicationId: 'app_remove',
    clientId: 'client_claude',
  });
  workos.state.beforeAuthorizedDelete = async (): Promise<undefined> => {
    assert.equal((await owner('DELETE', `/api/v1/users/${person.listedId}`)).status, 204);
    return undefined;
  };
  assert.equal((await visitor('DELETE', path, { headers: person.headers })).status, 404);
  const removed = (await owner('GET', `/api/v1/clients/${id}`)).body;
  assert.deepEqual([removed.status, removed.disconnectedAt], ['revoked', null]);
});
