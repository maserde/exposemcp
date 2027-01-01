import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import type { HTTPMethods } from 'fastify';

type Hub = Awaited<ReturnType<typeof startTestHub>>;
type Response = Awaited<ReturnType<Hub['owner']>>;
type Request = (method: HTTPMethods, path: string, body?: object) => Promise<Response>;
type Db = ReturnType<typeof openDatabase>;

interface Grant {
  mcpId: string;
  toolIds: string[];
  includeFutureTools: boolean;
}

interface Fixture {
  local: Request;
  owner: Request;
  delegate: Request;
  db: Db;
  delegateId: string;
  allowed: Grant;
  extra: Grant;
  emptyForeign: Grant;
  inheritable: Grant;
  heldGroup: string;
  foreignGroup: string;
}

/** Logs in through fake WorkOS while keeping the cookie stable across requests. */
async function consoleClient(hub: Hub): Promise<Request> {
  const response = await hub.logIn();
  assert.equal(response.status, 302);
  const cookie = response.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ');
  return (method, path, body) => hub.visitor(method, path, { headers: { cookie, origin: hub.url }, body });
}

/** Creates a caller with both direct and inherited grants and three distinct MCP trust cases. */
async function setup(t: TestContext): Promise<Fixture> {
  const hub = await startTestHub(t);
  const db = openDatabase(hub.paths.database);
  t.after(() => db.destroy());
  await hub.connectRelay('fixture', [
    online('reports', ['read', 'write']),
    online('shared', ['read']),
    online('private', ['read']),
  ]);
  const mcps = await db.selectFrom('mcps').select(['id', 'name']).execute();
  const tools = await db.selectFrom('tools').select(['id', 'mcp_id', 'name']).execute();
  const reports = mcps.find(({ name }) => name === 'reports')!.id;
  const shared = mcps.find(({ name }) => name === 'shared')!.id;
  const privateMcp = mcps.find(({ name }) => name === 'private')!.id;
  const read = tools.find(({ mcp_id, name }) => mcp_id === reports && name === 'read')!.id;
  const write = tools.find(({ mcp_id, name }) => mcp_id === reports && name === 'write')!.id;
  const allowed = { mcpId: reports, toolIds: [read], includeFutureTools: false };
  const extra = { mcpId: reports, toolIds: [read, write], includeFutureTools: false };
  const emptyForeign = { mcpId: privateMcp, toolIds: [], includeFutureTools: false };
  const inheritable = {
    mcpId: shared,
    toolIds: [tools.find(({ mcp_id }) => mcp_id === shared)!.id],
    includeFutureTools: true,
  };
  const local: Request = (method, path, body) => hub.owner(method, path, { body });
  const heldGroup = await create(local, '/api/v1/mcp-tool-groups', { name: 'held', access: [inheritable] });
  const foreignGroup = await create(local, '/api/v1/mcp-tool-groups', { name: 'foreign', access: [extra] });
  const role = await create(local, '/api/v1/roles', {
    name: 'delegate',
    actions: ['users.manage', 'api_keys.manage', 'clients.manage', 'mcp_tool_groups.manage'],
  });
  const delegateId = await create(local, '/api/v1/users', {
    email: 'delegate@example.com',
    access: [allowed],
    mcpToolGroupIds: [heldGroup],
  });
  assert.equal((await local('PUT', `/api/v1/users/${delegateId}/role`, { roleId: role })).status, 200);
  const owner = await consoleClient(hub);
  hub.workos.state.user = { id: 'user_delegate', email: 'delegate@example.com', email_verified: true };
  hub.workos.state.authTime = Math.floor(Date.now() / 1000);
  const delegate = await consoleClient(hub);
  return { local, owner, delegate, db, delegateId, allowed, extra, emptyForeign, inheritable, heldGroup, foreignGroup };
}

/** Creates a REST fixture and returns its generated ID. */
async function create(request: Request, path: string, body: object): Promise<string> {
  const result = await request('POST', path, body);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(typeof result.body.id, 'string');
  return result.body.id;
}

/** Verifies a rejected grant and the identifiers in its diagnostic. */
function denied(response: Response, mcpId: string, toolId?: string): void {
  assert.deepEqual([response.status, response.body.code], [403, 'access_not_held']);
  assert.ok(response.body.detail.includes(mcpId), response.body.detail);
  if (toolId) {
    assert.ok(response.body.detail.includes(toolId), response.body.detail);
  }
}

/** Inserts a client with a safe redirect URI and no vendor side effects. */
async function client(
  db: Db,
  id: string,
  userId: string,
  status: 'pending' | 'revoked' | 'active',
  userEmail: string | null = null,
): Promise<string> {
  await db
    .insertInto('credentials')
    .values({
      id,
      user_id: userId,
      user_email: userEmail,
      type: 'oauth_grant',
      name: id,
      client_id: id,
      status,
      redirect_uris: '["https://client.example.com/callback"]',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    })
    .execute();
  return `/api/v1/clients/${id}`;
}

test('delegates can create users with held tools but cannot grant other tools through access or mcpIds', async (t) => {
  const { delegate, allowed, extra, inheritable } = await setup(t);
  const path = '/api/v1/users';
  denied(await delegate('POST', path, { email: 'direct@example.com', access: [extra] }), extra.mcpId, extra.toolIds[1]);
  denied(
    await delegate('POST', path, { email: 'alias@example.com', mcpIds: [extra.mcpId] }),
    extra.mcpId,
    extra.toolIds[1],
  );
  await create(delegate, path, { email: 'allowed@example.com', access: [allowed, inheritable] });
  await create(delegate, path, { email: 'alias-allowed@example.com', mcpIds: [inheritable.mcpId] });
});

test('user updates use the effective delta and do not let callers add tools to themselves', async (t) => {
  const { local, delegate, delegateId, allowed, extra, heldGroup, inheritable } = await setup(t);
  const target = await create(local, '/api/v1/users', {
    email: 'target@example.com',
    access: [extra],
    mcpToolGroupIds: [heldGroup],
  });
  const path = `/api/v1/users/${target}`;
  assert.equal((await delegate('PATCH', path, { access: [allowed, inheritable] })).status, 200);
  denied(await delegate('PATCH', path, { mcpIds: [extra.mcpId] }), extra.mcpId, extra.toolIds[1]);
  denied(await delegate('PATCH', `/api/v1/users/${delegateId}`, { access: [extra] }), extra.mcpId, extra.toolIds[1]);
  assert.equal((await delegate('PATCH', `/api/v1/users/${delegateId}`, { access: [allowed] })).status, 200);
});

test('adding an MCP with no tools still requires MCP access', async (t) => {
  const { delegate, allowed, emptyForeign } = await setup(t);
  const path = '/api/v1/mcp-tool-groups';
  denied(await delegate('POST', path, { name: 'empty-foreign', access: [emptyForeign] }), emptyForeign.mcpId);
  await create(delegate, path, { name: 'empty-held', access: [{ ...allowed, toolIds: [] }] });
});

test('turning on future tools requires the same opt-in while turning it off needs no such right', async (t) => {
  const { local, delegate, allowed, inheritable } = await setup(t);
  const id = await create(local, '/api/v1/mcp-tool-groups', { name: 'target', access: [allowed] });
  const path = `/api/v1/mcp-tool-groups/${id}`;
  const future = { ...allowed, includeFutureTools: true };
  const refused = await delegate('PATCH', path, { access: [future] });
  denied(refused, allowed.mcpId);
  assert.match(refused.body.detail, /includeFutureTools/);
  assert.equal((await delegate('PATCH', path, { access: [allowed, inheritable] })).status, 200);
  assert.equal((await local('PATCH', path, { access: [future, inheritable] })).status, 200);
  assert.equal((await delegate('PATCH', path, { access: [allowed, inheritable] })).status, 200);
});

test('user group assignments check the whole new group even when the tools are already effective', async (t) => {
  const { local, delegate, extra, heldGroup, foreignGroup } = await setup(t);
  const target = await create(local, '/api/v1/users', { email: 'target@example.com', access: [extra] });
  const path = `/api/v1/users/${target}`;
  denied(
    await delegate('POST', '/api/v1/users', { email: 'group@example.com', mcpToolGroupIds: [foreignGroup] }),
    extra.mcpId,
    extra.toolIds[1],
  );
  denied(await delegate('PATCH', path, { mcpToolGroupIds: [foreignGroup] }), extra.mcpId, extra.toolIds[1]);
  await create(delegate, '/api/v1/users', { email: 'held@example.com', mcpToolGroupIds: [heldGroup] });
  assert.equal((await delegate('PATCH', path, { mcpToolGroupIds: [heldGroup] })).status, 200);
  assert.equal((await local('PATCH', path, { mcpToolGroupIds: [foreignGroup] })).status, 200);
  assert.equal((await delegate('PATCH', path, { mcpToolGroupIds: [] })).status, 200);
});

test('API key creation checks direct grants and groups before a key is returned', async (t) => {
  const { delegate, allowed, extra, heldGroup, foreignGroup } = await setup(t);
  const path = '/api/v1/api-keys';
  const args = { name: 'key-fixture', expiresAt: '2099-01-01T00:00:00.000Z' };
  denied(await delegate('POST', path, { ...args, access: [extra] }), extra.mcpId, extra.toolIds[1]);
  denied(await delegate('POST', path, { ...args, mcpToolGroupIds: [foreignGroup] }), extra.mcpId, extra.toolIds[1]);
  const result = await delegate('POST', path, { ...args, access: [allowed], mcpToolGroupIds: [heldGroup] });
  assert.equal(result.status, 201);
  assert.equal(typeof result.body.key, 'string');
});

test('API key edits check the effective delta and newly assigned groups, but permit removals', async (t) => {
  const { local, delegate, allowed, extra, heldGroup, foreignGroup } = await setup(t);
  const id = await create(local, '/api/v1/api-keys', {
    name: 'key-fixture',
    expiresAt: '2099-01-01T00:00:00.000Z',
    access: [extra],
  });
  const path = `/api/v1/api-keys/${id}`;
  denied(await delegate('PATCH', path, { mcpToolGroupIds: [foreignGroup] }), extra.mcpId, extra.toolIds[1]);
  assert.equal((await local('PATCH', path, { mcpToolGroupIds: [foreignGroup] })).status, 200);
  assert.equal((await delegate('PATCH', path, { access: [allowed], mcpToolGroupIds: [heldGroup] })).status, 200);
  denied(await delegate('PATCH', path, { access: [extra] }), extra.mcpId, extra.toolIds[1]);
  assert.equal((await delegate('PATCH', path, { access: [allowed], mcpToolGroupIds: [] })).status, 200);
});

test('MCP tool group creation and edits grant only held tools and can remove tools not held', async (t) => {
  const { local, delegate, allowed, extra } = await setup(t);
  const collection = '/api/v1/mcp-tool-groups';
  denied(await delegate('POST', collection, { name: 'denied', access: [extra] }), extra.mcpId, extra.toolIds[1]);
  await create(delegate, collection, { name: 'allowed', access: [allowed] });
  const id = await create(local, collection, { name: 'existing', access: [extra] });
  const path = `${collection}/${id}`;
  assert.equal((await delegate('PATCH', path, { access: [allowed] })).status, 200);
  denied(await delegate('PATCH', path, { access: [extra] }), extra.mcpId, extra.toolIds[1]);
});

// "access group" is the old name of "MCP tool group" (BE-90).
test('legacy and canonical MCP tool group paths share responses, action checks and delegation limits', async (t) => {
  const { local, owner, delegate, allowed, extra } = await setup(t);
  const legacy = '/api/v1/access-groups';
  const canonical = '/api/v1/mcp-tool-groups';
  const created = await delegate('POST', legacy, { name: 'alias-fixture', access: [allowed] });
  assert.equal(created.status, 201);
  assert.equal(created.headers.location, `${canonical}/${created.body.id}`);
  const path = `/${created.body.id}`;
  assert.deepEqual((await delegate('GET', legacy + path)).body, (await delegate('GET', canonical + path)).body);
  assert.deepEqual((await delegate('GET', legacy)).body, (await delegate('GET', canonical)).body);
  for (const base of [legacy, canonical]) {
    denied(await delegate('PATCH', base + path, { access: [extra] }), extra.mcpId, extra.toolIds[1]);
    assert.equal((await delegate('PATCH', base + path, { access: [allowed] })).status, 200);
  }
  const spec = await owner('GET', '/api/v1/openapi.json');
  assert.ok(spec.body.paths[canonical]);
  assert.equal(spec.body.paths[legacy], undefined);
  assert.equal((await local('DELETE', legacy + path)).status, 204);
  assert.equal((await local('GET', canonical + path)).body.code, 'mcp_tool_group_not_found');
});

test('client access changes can remove unknown tools but cannot add them, including the legacy route', async (t) => {
  const { local, delegate, db, allowed, extra } = await setup(t);
  const path = await client(db, 'crd_fixture', 'user_other', 'active');
  assert.equal((await local('PATCH', path, { access: [extra] })).status, 200);
  assert.equal((await delegate('PATCH', path, { access: [allowed] })).status, 200);
  denied(
    await delegate('PATCH', '/api/v1/oauth-grants/crd_fixture', { access: [extra] }),
    extra.mcpId,
    extra.toolIds[1],
  );
  assert.equal((await delegate('PATCH', path, { access: [] })).status, 200);
  assert.equal((await delegate('PATCH', path, { access: [allowed] })).status, 200);
});

test('delegates cannot assign foreign groups or edit group membership on owner clients', async (t) => {
  const { delegate, db, extra, foreignGroup, heldGroup } = await setup(t);
  const path = await client(db, 'crd_groups', 'user_other', 'active');
  denied(await delegate('PATCH', path, { mcpToolGroupIds: [foreignGroup] }), extra.mcpId, extra.toolIds[1]);
  assert.equal((await delegate('PATCH', path, { mcpToolGroupIds: [heldGroup] })).status, 200);

  const ownerPath = await client(db, 'crd_owner_groups', 'user_owner', 'active');
  const refused = await delegate('PATCH', ownerPath, { mcpToolGroupIds: [heldGroup] });
  assert.deepEqual([refused.status, refused.body.code], [403, 'owner_client']);
});

test('delegates must hold retained groups when unblocking or remembering an unlisted client', async (t) => {
  const { local, delegate, db, allowed, extra, foreignGroup, heldGroup } = await setup(t);
  const path = await client(db, 'crd_saved', 'user_other', 'revoked');
  const saved = await local('PATCH', path, { access: [allowed], mcpToolGroupIds: [foreignGroup] });
  assert.equal(saved.status, 200);

  denied(await delegate('PATCH', path, { status: 'active', access: [] }), extra.mcpId, extra.toolIds[1]);
  denied(await delegate('PATCH', path, { rememberApp: true }), extra.mcpId, extra.toolIds[1]);
  assert.equal((await local('GET', path)).body.status, 'revoked');

  const changed = await delegate('PATCH', path, { status: 'active', mcpToolGroupIds: [heldGroup] });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body.mcpToolGroupIds, [heldGroup]);
});

test('approval, unblocking, and remembering require all resulting client access', async (t) => {
  const { local, delegate, db, allowed, extra } = await setup(t);
  for (const [status, change] of [
    ['pending', { status: 'active' }],
    ['revoked', { status: 'active' }],
    ['active', { rememberApp: true }],
  ] as const) {
    const path = await client(db, `crd_${status}`, 'user_other', status);
    assert.equal((await local('PATCH', path, { access: [extra] })).status, 200);
    denied(await delegate('PATCH', path, change), extra.mcpId, extra.toolIds[1]);
    assert.equal((await delegate('PATCH', path, { ...change, access: [allowed] })).status, 200);
  }
});

test('approving or remembering a listed client checks its inherited listed-user access', async (t) => {
  const { local, delegate, db, extra, heldGroup, foreignGroup } = await setup(t);
  const id = await create(local, '/api/v1/users', { email: 'target@example.com', mcpToolGroupIds: [foreignGroup] });
  await db.updateTable('users').set({ login_user_id: 'user_target' }).where('id', '=', id).execute();
  const path = await client(db, 'crd_listed', 'user_target', 'pending');

  denied(await delegate('PATCH', path, { status: 'active' }), extra.mcpId, extra.toolIds[1]);
  denied(await delegate('PATCH', path, { rememberApp: true }), extra.mcpId, extra.toolIds[1]);

  assert.equal((await local('PATCH', `/api/v1/users/${id}`, { mcpToolGroupIds: [heldGroup] })).status, 200);
  assert.equal((await delegate('PATCH', path, { status: 'active', rememberApp: true })).status, 200);
});

test('delegates may read owner clients, but only unlimited callers may change or delete them', async (t) => {
  const { owner, local, delegate, db, extra } = await setup(t);
  const path = await client(db, 'crd_owner', 'user_owner', 'active');
  assert.equal((await delegate('GET', path)).status, 200);
  const patch = await delegate('PATCH', path, { name: 'renamed' });
  const remove = await delegate('DELETE', '/api/v1/oauth-grants/crd_owner');
  assert.deepEqual([patch.status, patch.body.code], [403, 'owner_client']);
  assert.deepEqual([remove.status, remove.body.code], [403, 'owner_client']);
  assert.equal((await owner('PATCH', path, { access: [extra] })).status, 200);
  assert.equal((await local('DELETE', path)).status, 204);
});

test('protects owner clients by saved email before the first owner login, then by ID only', async (t) => {
  const hub = await startTestHub(t);
  const db = openDatabase(hub.paths.database);
  t.after(() => db.destroy());
  const local: Request = (method, path, body) => hub.owner(method, path, { body });
  const group = await create(local, '/api/v1/mcp-tool-groups', { name: 'team' });
  const role = await create(local, '/api/v1/roles', { name: 'delegate', actions: ['clients.manage'] });
  const user = await create(local, '/api/v1/users', { email: 'delegate@example.com', mcpToolGroupIds: [group] });
  assert.equal((await local('PUT', `/api/v1/users/${user}/role`, { roleId: role })).status, 200);
  const ownerAccount = hub.workos.state.user;
  hub.workos.state.user = { id: 'user_delegate', email: 'delegate@example.com', email_verified: true };
  hub.workos.state.authTime = Math.floor(Date.now() / 1000);
  const delegate = await consoleClient(hub);
  const prior = await client(db, 'crd_prior_owner', 'user_other', 'active', 'OwNeR@ExAmPlE.cOm');
  const ownerPath = await client(db, 'crd_known_owner', 'user_owner', 'active', 'old@example.com');
  assert.equal((await delegate('GET', prior)).status, 200);
  const patch = await delegate('PATCH', prior, { name: 'renamed' });
  const remove = await delegate('DELETE', prior);
  assert.deepEqual(
    [
      [patch.status, patch.body.code],
      [remove.status, remove.body.code],
    ],
    [
      [403, 'owner_client'],
      [403, 'owner_client'],
    ],
  );
  hub.workos.state.user = ownerAccount;
  const owner = await consoleClient(hub);
  assert.equal((await delegate('PATCH', prior, { name: 'allowed' })).status, 200);
  assert.equal((await delegate('DELETE', prior)).status, 204);
  const known = await delegate('DELETE', ownerPath);
  assert.deepEqual([known.status, known.body.code], [403, 'owner_client']);
  assert.equal((await owner('DELETE', ownerPath)).status, 204);
});

test('inherited tools and future-tool flags cannot hide new direct grants', async (t) => {
  const { local, delegate, allowed, extra } = await setup(t);
  const group = await create(local, '/api/v1/mcp-tool-groups', {
    name: 'inherited-only',
    access: [{ ...extra, includeFutureTools: true }],
  });
  const user = await create(local, '/api/v1/users', { email: 'target@example.com', mcpToolGroupIds: [group] });
  const key = await create(local, '/api/v1/api-keys', {
    name: 'target-key',
    expiresAt: '2099-01-01T00:00:00.000Z',
    mcpToolGroupIds: [group],
  });
  for (const path of [`/api/v1/users/${user}`, `/api/v1/api-keys/${key}`]) {
    const toolCopy = await delegate('PATCH', path, { access: [extra] });
    const futureCopy = await delegate('PATCH', path, { access: [{ ...allowed, includeFutureTools: true }] });
    assert.deepEqual(
      [
        [toolCopy.status, toolCopy.body.code],
        [futureCopy.status, futureCopy.body.code],
      ],
      [
        [403, 'access_not_held'],
        [403, 'access_not_held'],
      ],
      path,
    );
    assert.ok(toolCopy.body.detail.includes(extra.toolIds[1]));
    assert.match(futureCopy.body.detail, /includeFutureTools/);
    const direct = await delegate('PATCH', path, { access: [allowed] });
    assert.deepEqual([direct.status, direct.body.access], [200, [allowed]]);
    assert.equal((await delegate('PATCH', path, { access: [], mcpToolGroupIds: [] })).status, 200);
  }
});

test('creating and removing an old email entry leaves clients linked to another user untouched', async (t) => {
  const { local, owner, delegate, db, allowed, extra } = await setup(t);
  const role = await create(local, '/api/v1/roles', { name: 'more-rights', actions: ['roles.manage'] });
  const target = await create(local, '/api/v1/users', { email: 'current@example.com', access: [extra] });
  assert.equal((await local('PUT', `/api/v1/users/${target}/role`, { roleId: role })).status, 200);
  const paths = await Promise.all([
    client(db, 'crd_old_email', 'user_target', 'active', 'OLD@example.com'),
    client(db, 'crd_sibling', 'user_target', 'active', 'current@example.com'),
  ]);

  assert.equal((await local('PATCH', paths[0]!, { access: [extra] })).status, 200);
  await db.updateTable('users').set({ login_user_id: 'user_target' }).where('id', '=', target).execute();

  for (const caller of [delegate, owner]) {
    const created = await caller('POST', '/api/v1/users', { email: 'old@example.com', access: [allowed] });
    assert.equal(created.status, 201);

    const removed = await caller('DELETE', `/api/v1/users/${created.body.id}`);
    assert.equal(removed.status, 204);

    const apps = await Promise.all(paths.map((path) => caller('GET', path)));
    assert.deepEqual(
      { replacedAccess: created.body.replacedAccess, statuses: apps.map(({ body }) => body.status) },
      {
        replacedAccess: [],
        statuses: ['active', 'active'],
      },
    );
    assert.ok(apps.every(({ body }) => body.listedUserId === target));
  }
});
