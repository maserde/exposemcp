import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { readTestAudit } from '@exposemcp/hub/testing/read-test-audit.ts';
import { startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import type { HTTPMethods } from 'fastify';

type Hub = Awaited<ReturnType<typeof startTestHub>>;
type Response = Awaited<ReturnType<Hub['visitor']>>;
type ActorRequest = (method: HTTPMethods, path: string, body?: object) => Promise<Response>;

/** Creates a listed test user through the local API with a group and optional role. */
async function addUser(hub: Hub, name: string, roleId?: string): Promise<string> {
  const groups = await hub.owner('GET', '/api/v1/mcp-tool-groups');
  const group =
    groups.body.items[0] ?? (await hub.owner('POST', '/api/v1/mcp-tool-groups', { body: { name: 'team' } })).body;
  const created = await hub.owner('POST', '/api/v1/users', {
    body: { email: `${name}@example.com`, mcpToolGroupIds: [group.id] },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.roleId, null);
  if (roleId !== undefined) {
    const assigned = await hub.owner('PUT', `/api/v1/users/${created.body.id}/role`, { body: { roleId } });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.body.roleId, roleId);
  }
  return created.body.id;
}

/** Creates a role through the local API and returns its generated identity. */
async function addRole(hub: Hub, name: string, actions: string[]): Promise<string> {
  const created = await hub.owner('POST', '/api/v1/roles', { body: { name, actions } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.match(created.body.id, /^rol_[0-9a-f-]{36}$/);
  return created.body.id;
}

/** Logs in through the fake WorkOS and returns a request helper for the resulting console session. */
async function signIn(hub: Hub, name?: string, authenticatedAt?: number): Promise<ActorRequest> {
  if (name !== undefined) {
    hub.workos.state.user = { id: `user_${name}`, email: `${name}@example.com`, email_verified: true };
  }
  hub.workos.state.authTime = authenticatedAt ?? Math.floor(Date.now() / 1000);
  const response = await hub.logIn();
  assert.equal(response.status, 302);
  const cookie = response.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ');
  return (method, path, body) => hub.visitor(method, path, { headers: { cookie, origin: hub.url }, body });
}

/** Sets up a Hub and opens a separate database handle for fixture-only writes. */
async function setup(t: TestContext): Promise<{ hub: Hub; db: ReturnType<typeof openDatabase> }> {
  const hub = await startTestHub(t);
  const db = openDatabase(hub.paths.database);
  t.after(() => db.destroy());
  return { hub, db };
}

test('validates role CRUD, sorts saved choices, pages results and refuses deleting a role in use', async (t) => {
  const { hub } = await setup(t);
  const first = await addRole(hub, 'a-role', ['roles.assign', 'mcps.manage']);
  const second = await addRole(hub, 'b-role', ['activity.read']);
  const page = await hub.owner('GET', '/api/v1/roles?limit=1');
  assert.equal(page.status, 200);
  assert.deepEqual(
    page.body.items.map(({ name }: { name: string }) => name),
    ['a-role'],
  );
  assert.equal(page.body.nextCursor, first);
  assert.deepEqual(
    (await hub.owner('GET', `/api/v1/roles?limit=1&cursor=${first}`)).body.items.map(
      ({ name }: { name: string }) => name,
    ),
    ['b-role'],
  );
  const got = await hub.owner('GET', `/api/v1/roles/${first}`);
  assert.partialDeepStrictEqual(got.body, { name: 'a-role', userCount: 0, actions: ['mcps.manage', 'roles.assign'] });
  const missing = await hub.owner('GET', '/api/v1/roles/rol_missing');
  assert.deepEqual([missing.status, missing.body.code], [404, 'role_not_found']);
  for (const body of [
    { name: 'OwNeR', actions: ['roles.read'] },
    { name: 'USER', actions: ['roles.read'] },
    { name: 'owner', actions: ['roles.read'] },
    { name: 'user', actions: ['roles.read'] },
    { name: 'none', actions: [] },
    { name: 'unknown', actions: ['unknown.read'] },
  ]) {
    const response = await hub.owner('POST', '/api/v1/roles', { body });
    assert.deepEqual([response.status, response.body.code], [422, 'validation_failed']);
  }
  assert.equal(
    (await hub.owner('POST', '/api/v1/roles', { body: { name: 'a-role', actions: ['roles.read'] } })).body.code,
    'role_exists',
  );
  assert.equal(
    (await hub.owner('PATCH', `/api/v1/roles/${first}`, { body: { name: 'b-role' } })).body.code,
    'role_exists',
  );
  assert.equal((await hub.owner('PATCH', `/api/v1/roles/${first}`, { body: { name: 'oWnEr' } })).status, 422);
  assert.equal(
    (await hub.owner('PATCH', `/api/v1/roles/${first}`, { body: { actions: ['future.read'] } })).status,
    422,
  );
  const stale = await hub.owner('PATCH', `/api/v1/roles/${first}`, {
    body: { actions: ['roles.read'], expectedActions: ['roles.read'] },
  });
  assert.deepEqual([stale.status, stale.body.code], [409, 'resource_changed']);
  const changed = await hub.owner('PATCH', `/api/v1/roles/${first}`, {
    body: { actions: ['roles.read'], expectedActions: ['roles.assign', 'mcps.manage'] },
  });
  assert.deepEqual([changed.status, changed.body.actions], [200, ['roles.read']]);
  await addUser(hub, 'one', first);
  await addUser(hub, 'two', first);
  const used = await hub.owner('DELETE', `/api/v1/roles/${first}`);
  assert.deepEqual(
    [used.status, used.body.code, used.body.detail],
    [409, 'role_in_use', 'This role is assigned to 2 people.'],
  );
  assert.equal((await hub.owner('DELETE', `/api/v1/roles/${second}`)).status, 204);
});

test('an unknown assignment body roleId returns a field validation error', async (t) => {
  const { hub } = await setup(t);
  const id = await addUser(hub, 'target');
  const path = `/api/v1/users/${id}`;
  const response = await hub.owner('PUT', `${path}/role`, { body: { roleId: 'rol_missing' } });
  assert.deepEqual(
    [response.status, response.body.code, response.body.errors],
    [422, 'validation_failed', [{ field: 'roleId', message: 'No role has ID rol_missing.' }]],
  );
  assert.equal((await hub.owner('GET', path)).body.roleId, null);
});

test('an unknown role in a role route path still returns not found', async (t) => {
  const { hub } = await setup(t);
  const path = '/api/v1/roles/rol_missing';
  for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
    const response = await hub.owner(method, path, method === 'PATCH' ? { body: { name: 'renamed' } } : undefined);
    assert.deepEqual([response.status, response.body.code], [404, 'role_not_found'], method);
  }
});

test('checks both versions of a role, both sides of an assignment, and the current role for user writes', async (t) => {
  const { hub } = await setup(t);
  const managerRole = await addRole(hub, 'delegate', ['roles.manage', 'roles.assign', 'users.manage', 'mcps.manage']);
  const foreignRole = await addRole(hub, 'foreign', ['api_keys.manage']);
  const foreignUser = await addUser(hub, 'target', foreignRole);
  const ownId = await addUser(hub, 'delegate', managerRole);
  const otherId = await addUser(hub, 'other');
  const reader = await addRole(hub, 'reader', ['mcps.read']);
  const delegate = await signIn(hub, 'delegate');
  const refusals: [HTTPMethods, string, object | undefined, string][] = [
    ['POST', '/api/v1/roles', { name: 'too-much', actions: ['api_keys.manage'] }, 'action_not_held'],
    ['PATCH', `/api/v1/roles/${foreignRole}`, { actions: ['mcps.read'] }, 'action_not_held'],
    ['PATCH', `/api/v1/roles/${reader}`, { actions: ['api_keys.manage'] }, 'action_not_held'],
    ['DELETE', `/api/v1/roles/${foreignRole}`, undefined, 'action_not_held'],
    ['PATCH', `/api/v1/roles/${managerRole}`, { name: 'rename-own-role' }, 'own_role_change'],
    ['PUT', `/api/v1/users/${ownId}/role`, { roleId: reader }, 'own_role_change'],
    ['PUT', `/api/v1/users/${ownId}/role`, { roleId: null }, 'own_role_change'],
    ['PUT', `/api/v1/users/${foreignUser}/role`, { roleId: reader }, 'action_not_held'],
    ['PUT', `/api/v1/users/${otherId}/role`, { roleId: foreignRole }, 'action_not_held'],
    ['PATCH', `/api/v1/users/${foreignUser}`, {}, 'action_not_held'],
    ['DELETE', `/api/v1/users/${foreignUser}`, undefined, 'action_not_held'],
    ['POST', `/api/v1/users/${foreignUser}/invitations`, undefined, 'action_not_held'],
  ];
  for (const [method, path, body, code] of refusals) {
    const denied = await delegate(method, path, body);
    assert.deepEqual([denied.status, denied.body.code], [403, code], `${method} ${path}`);
    if (code === 'action_not_held') {
      assert.equal(denied.body.detail, 'You do not hold these actions: api_keys.manage, api_keys.read.');
    }
  }
  const invalidAssignment = await delegate('PUT', `/api/v1/users/${otherId}/role`, { roleId: 'owner' });
  assert.deepEqual(
    [invalidAssignment.status, invalidAssignment.body.code, invalidAssignment.body.errors],
    [422, 'validation_failed', [{ field: 'roleId', message: 'No role has ID owner.' }]],
  );
  assert.equal((await delegate('PATCH', `/api/v1/users/${otherId}`, { roleId: reader })).status, 422);
  assert.equal((await delegate('POST', '/api/v1/users', { email: 'new@example.com', roleId: reader })).status, 422);
  const assigned = await delegate('PUT', `/api/v1/users/${otherId}/role`, { roleId: reader });
  assert.deepEqual([assigned.status, assigned.body.roleId], [200, reader]);
  const entry = (await readTestAudit(hub.paths.logs)).find(
    ({ event, actor, resourceId }) => event === 'owner_change' && actor === 'user' && resourceId === otherId,
  );
  assert.partialDeepStrictEqual(entry, {
    actorId: ownId,
    actorEmail: 'delegate@example.com',
    details: { roleId: reader },
  });
});

test('session permissions refresh at the next request while My access stays available', async (t) => {
  const { hub, db } = await setup(t);
  const role = await addRole(hub, 'editor', ['roles.manage']);
  const id = await addUser(hub, 'editor', role);
  const actor = await signIn(hub, 'editor');
  assert.equal((await actor('GET', '/api/v1/me')).status, 200);
  assert.equal((await actor('GET', '/api/v1/roles')).status, 200);
  const assignment = await actor('PUT', `/api/v1/users/${id}/role`, { roleId: null });
  assert.deepEqual([assignment.status, assignment.body.code], [403, 'action_required']);
  assert.equal(
    (await hub.owner('PATCH', `/api/v1/roles/${role}`, { body: { actions: ['roles.assign', 'mcps.manage'] } })).status,
    200,
  );
  await db.insertInto('role_actions').values({ role_id: role, action: 'unknown.saved' }).execute();
  const session = await actor('GET', '/api/v1/session');
  assert.partialDeepStrictEqual(session.body, {
    role: 'user',
    customRole: { id: role, name: 'editor' },
    actions: ['mcps.manage', 'mcps.read', 'roles.assign', 'roles.read'],
  });
  assert.equal((await actor('GET', '/api/v1/mcps')).status, 200);
  assert.equal(
    (await actor('POST', '/api/v1/roles', { name: 'blocked', actions: ['roles.read'] })).body.code,
    'action_required',
  );
  assert.equal((await hub.owner('PUT', `/api/v1/users/${id}/role`, { body: { roleId: null } })).status, 200);
  assert.equal((await actor('GET', '/api/v1/mcps')).body.code, 'action_required');
  assert.partialDeepStrictEqual((await actor('GET', '/api/v1/session')).body, {
    role: 'user',
    customRole: null,
    actions: [],
  });
});

test('delegates cannot edit or assign a role with an unknown saved action', async (t) => {
  const { hub, db } = await setup(t);
  const delegateRole = await addRole(hub, 'delegate', ['roles.manage', 'roles.assign']);
  const targetRole = await addRole(hub, 'future-role', ['roles.read']);
  await addUser(hub, 'delegate', delegateRole);
  const user = await addUser(hub, 'target');
  await db.insertInto('role_actions').values({ role_id: targetRole, action: 'future.saved' }).execute();
  const actor = await signIn(hub, 'delegate');
  const edit = await actor('PATCH', `/api/v1/roles/${targetRole}`, { name: 'renamed' });
  const assign = await actor('PUT', `/api/v1/users/${user}/role`, { roleId: targetRole });
  assert.deepEqual(
    [
      [edit.status, edit.body.code],
      [assign.status, assign.body.code],
    ],
    [
      [403, 'action_not_held'],
      [403, 'action_not_held'],
    ],
  );
  assert.equal(edit.body.detail, 'You do not hold these actions: future.saved.');
  assert.equal(assign.body.detail, 'You do not hold these actions: future.saved.');
  assert.equal((await hub.owner('PATCH', `/api/v1/roles/${targetRole}`, { body: { name: 'renamed' } })).status, 200);
  assert.equal((await hub.owner('PUT', `/api/v1/users/${user}/role`, { body: { roleId: targetRole } })).status, 200);
  const target = await signIn(hub, 'target');
  assert.deepEqual((await target('GET', '/api/v1/session')).body.actions, ['roles.read']);
});

test('every role write and assignment needs a recent console login', async (t) => {
  const { hub } = await setup(t);
  const role = await addRole(hub, 'existing', ['roles.read']);
  const id = await addUser(hub, 'target');
  const owner = await signIn(hub, undefined, Math.floor(Date.now() / 1000) - 3600);
  const writes: [HTTPMethods, string, object | undefined][] = [
    ['POST', '/api/v1/roles', { name: 'new', actions: ['roles.read'] }],
    ['PATCH', `/api/v1/roles/${role}`, { name: 'renamed' }],
    ['DELETE', `/api/v1/roles/${role}`, undefined],
    ['PUT', `/api/v1/users/${id}/role`, { roleId: role }],
  ];
  for (const [method, path, body] of writes) {
    const response = await owner(method, path, body);
    assert.deepEqual([response.status, response.body.code], [403, 'fresh_login_needed']);
  }
});
