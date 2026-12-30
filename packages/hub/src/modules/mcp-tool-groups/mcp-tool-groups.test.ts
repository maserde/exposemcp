import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { UserRepository } from '@exposemcp/hub/modules/users/user-repository.ts';
import { legacyGrant, seedLegacyClient } from '@exposemcp/hub/testing/oauth-browser.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
type TestResponse = Awaited<ReturnType<TestHub['owner']>>;
type ExposedMcp = Awaited<ReturnType<TestHub['expose']>>;

interface ClientRow {
  id: string;
  clientId: string;
  status: string;
  listedUserId: string | null;
  access: unknown[];
}
interface NamedTool {
  name: string;
}
interface ToolListBody {
  result: { tools: NamedTool[] };
}
interface ToolListResponse {
  body: ToolListBody;
}
interface McpToolGroupFixture extends TestHub {
  relay: Awaited<ReturnType<TestHub['connectRelay']>>;
  files: ExposedMcp;
  empty: ExposedMcp;
  person: ListedPerson;
  read: any;
  write: any;
  groupsPost: (name: string, access?: object[]) => Promise<TestResponse>;
  addUser: (change?: object, email?: string) => Promise<TestResponse>;
  token: (clientId: string, sub?: string) => Promise<string>;
  list: (value: string) => Promise<TestResponse>;
  call: (value: string, name: string) => Promise<TestResponse>;
  clientRows: () => Promise<ClientRow[]>;
  profileReads: () => number;
}
interface ListedPerson {
  id: string;
  email: string;
  email_verified: boolean;
  first_name: string;
  last_name: string;
  profile_picture_url: string;
}

const groups = '/api/v1/mcp-tool-groups';
const users = '/api/v1/users';
const keys = '/api/v1/api-keys';
const clients = '/api/v1/clients';
const expiresAt = '2099-01-01T00:00:00.000Z';

/** Starts an isolated Hub with a real Relay connection and two known tools. */
async function setup(t: TestContext): Promise<McpToolGroupFixture> {
  const hub = await startTestHub(t);
  const relay = await hub.connectRelay('home', [online('files', ['read', 'write']), online('empty', [])]);
  const files = await hub.expose('files');
  const empty = await hub.expose('empty');
  const person = {
    id: 'user_listed',
    email: 'Listed@Example.com',
    email_verified: true,
    first_name: 'Listed',
    last_name: 'Person',
    profile_picture_url: 'https://example.com/avatar.png',
  };
  hub.workos.state.users.push(person);
  const {
    body: {
      items: [read, write],
    },
  } = await hub.owner('GET', `/api/v1/mcps/${files.id}/tools`);
  const groupsPost = (name: string, access?: object[]): Promise<TestResponse> =>
    hub.owner('POST', groups, { body: { name, access } });
  const addUser = (change: object = {}, email: string = person.email): Promise<TestResponse> =>
    hub.owner('POST', users, { body: { email, ...change } });

  const token = (clientId: string, sub: string = person.id): Promise<string> =>
    hub.tokens.issue(files.hostname, { sub, client_id: clientId });
  const list = (value: string): Promise<TestResponse> => hub.mcp(files.hostname, value, 'tools/list');
  const call = (value: string, name: string): Promise<TestResponse> =>
    hub.mcp(files.hostname, value, 'tools/call', { name, arguments: {} });
  const clientRows = async (): Promise<ClientRow[]> =>
    (await hub.owner('GET', clients)).body.items as {
      id: string;
      clientId: string;
      status: string;
      listedUserId: string | null;
      access: unknown[];
    }[];
  const profileReads = (): number =>
    hub.workos.state.requests.filter(({ path }) => path === `GET /user_management/users/${person.id}`).length;
  return {
    ...hub,
    relay,
    files,
    empty,
    person,
    read,
    write,
    groupsPost,
    addUser,
    token,
    list,
    call,
    clientRows,
    profileReads,
  };
}

/** Extracts the visible names from an MCP response. */
function names(response: ToolListResponse): string[] {
  return response.body.result.tools.map(({ name }) => name).sort();
}

interface OwnerGroupFixture {
  h: McpToolGroupFixture;
  token: string;
  path: string;
  id: string;
}

/** Connects an owner client and replaces its initial direct grant with a read-only group. */
async function ownerGroup(t: TestContext): Promise<OwnerGroupFixture> {
  const h = await setup(t);
  await h.logIn();
  const token = await h.tokens.issue(h.files.hostname);
  assert.equal((await h.list(token)).status, 200);

  const [client] = await h.clientRows();
  const path = `${clients}/${client!.id}`;
  const group = await h.groupsPost('readers', [{ mcpId: h.files.id, toolIds: [h.read.id] }]);
  assert.equal(group.status, 201);

  const id: string = group.body.id;
  const result = await h.owner('PATCH', path, {
    body: { access: [], expectedMcpToolGroupIds: [], mcpToolGroupIds: [id] },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.access, []);
  assert.deepEqual(result.body.mcpToolGroupIds, [id]);

  return { h, token, path, id };
}

test('an owner client lists and calls only group tools, including changes on the next request', async (t) => {
  const { h, token, id } = await ownerGroup(t);
  assert.deepEqual(names(await h.list(token)), ['read']);
  assert.equal((await h.call(token, 'read')).body.result.content[0].text, 'ran read');
  assert.equal((await h.call(token, 'write')).body.error.data.code, 'tool_not_found');

  const changed = await h.owner('PATCH', `${groups}/${id}`, { body: { access: [{ mcpId: h.files.id }] } });
  assert.equal(changed.status, 200);
  assert.equal((await h.call(token, 'write')).body.result.content[0].text, 'ran write');

  assert.equal((await h.owner('DELETE', `${groups}/${id}`)).status, 204);
  assert.equal((await h.list(token)).body.code, 'access_denied');
  assert.equal((await h.call(token, 'read')).body.code, 'access_denied');
});

test('owner client direct and group grants add up and survive removal of the other source', async (t) => {
  const { h, token, path, id } = await ownerGroup(t);
  const access = [{ mcpId: h.files.id, toolIds: [h.write.id] }];
  assert.equal((await h.owner('PATCH', path, { body: { access } })).status, 200);
  assert.deepEqual(names(await h.list(token)), ['read', 'write']);

  assert.equal((await h.owner('PATCH', path, { body: { mcpToolGroupIds: [] } })).status, 200);
  assert.deepEqual(names(await h.list(token)), ['write']);
  assert.equal((await h.call(token, 'read')).body.error.data.code, 'tool_not_found');

  const legacy = path.replace('/clients/', '/oauth-grants/');
  assert.equal((await h.owner('PATCH', legacy, { body: { mcpToolGroupIds: [id] } })).status, 200);
  assert.equal((await h.owner('PATCH', path, { body: { access: [] } })).status, 200);
  assert.deepEqual(names(await h.list(token)), ['read']);
});

test('client group edits reject stale and unknown IDs without losing the saved group', async (t) => {
  const { h, path, id } = await ownerGroup(t);
  const stale = await h.owner('PATCH', path, { body: { expectedMcpToolGroupIds: [], mcpToolGroupIds: [] } });
  assert.deepEqual([stale.status, stale.body.code], [409, 'resource_changed']);

  const unknown = await h.owner('PATCH', path, { body: { mcpToolGroupIds: ['missing'] } });
  assert.deepEqual([unknown.status, unknown.body.errors[0].field], [422, 'mcpToolGroupIds']);
  assert.deepEqual((await h.owner('GET', path)).body.mcpToolGroupIds, [id]);
});

test('group responses count clients separately from API keys', async (t) => {
  const { h, path, id } = await ownerGroup(t);
  const group = `${groups}/${id}`;
  const before = (await h.owner('GET', group)).body;
  assert.deepEqual([before.clientCount, before.apiKeyCount], [1, 0]);

  const key = await h.owner('POST', keys, { body: { name: 'script', expiresAt, mcpToolGroupIds: [id] } });
  assert.equal(key.status, 201);
  const changed = await h.owner('PATCH', group, { body: { name: 'renamed' } });
  assert.deepEqual([changed.body.clientCount, changed.body.apiKeyCount], [1, 1]);
  const event = h.events.find((entry) => entry.event === 'mcp_tool_group_changed' && entry.mcpToolGroupId === id);
  assert.deepEqual([event?.clientCount, event?.apiKeyCount, event?.userCount], [1, 1, 0]);

  assert.equal((await h.owner('DELETE', path)).status, 204);
  const after = (await h.owner('GET', groups)).body.items[0];
  assert.deepEqual([after.clientCount, after.apiKeyCount], [0, 1]);
});

test('both clients follow the union on the next list and call; overlapping grants survive one removal', async (t) => {
  const h = await setup(t);
  const grant = [{ mcpId: h.files.id, toolIds: [h.read.id] }];
  const a = (await h.groupsPost('first', grant)).body.id;
  const b = (await h.groupsPost('second', grant)).body.id;
  const made = await h.addUser({ mcpToolGroupIds: [a, b], access: [{ mcpId: h.files.id, toolIds: [h.write.id] }] });
  assert.equal(made.status, 201);
  const id = made.body.id;
  const tokens = await Promise.all([h.token('one'), h.token('two')]);
  for (const value of tokens) {
    assert.deepEqual(names(await h.list(value)), ['read', 'write']);
    assert.equal((await h.call(value, 'read')).body.result.content[0].text, 'ran read');
  }
  const sourcePage = await h.owner('GET', `${users}/${id}/tools?limit=1`);
  const [read] = sourcePage.body.items;
  assert.deepEqual([read.id, read.name, read.mcpId], [h.read.id, 'read', h.files.id]);
  assert.deepEqual(
    read.sources.map(({ mcpToolGroupId }: { mcpToolGroupId: string }) => mcpToolGroupId).sort(),
    [a, b].sort(),
  );
  const next = await h.owner('GET', `${users}/${id}/tools?limit=1&cursor=${sourcePage.body.nextCursor}`);
  assert.deepEqual(next.body.items[0].sources, [{ type: 'direct' }]);
  assert.equal((await h.owner('PATCH', `${groups}/${a}`, { body: { access: [] } })).status, 200);
  for (const value of tokens) {
    assert.deepEqual(names(await h.list(value)), ['read', 'write']);
  }
  assert.equal((await h.owner('PATCH', `${users}/${id}`, { body: { mcpToolGroupIds: [a] } })).status, 200);
  for (const value of tokens) {
    assert.deepEqual(names(await h.list(value)), ['write']);
    assert.equal((await h.call(value, 'read')).body.error.data.code, 'tool_not_found');
    assert.equal((await h.call(value, 'write')).body.result.content[0].text, 'ran write');
  }
  assert.ok((await h.clientRows()).every((client) => client.status === 'active' && client.listedUserId === id));
  assert.equal((await h.owner('PATCH', `${users}/${id}`, { body: { access: [] } })).status, 200);
  for (const value of tokens) {
    assert.equal((await h.list(value)).body.code, 'access_denied');
  }
});

test('group CRUD, pagination, counts, group-only API keys, and owner-only routes', async (t) => {
  const h = await setup(t);
  const create = await h.groupsPost('one', [{ mcpId: h.files.id, toolIds: [h.read.id] }]);
  assert.equal(create.status, 201);
  const id = create.body.id;
  assert.match(id, /^agr_/);
  assert.equal(create.headers.location, `${groups}/${id}`);
  assert.equal((await h.groupsPost('one')).body.code, 'mcp_tool_group_exists');
  const other = (await h.groupsPost('two')).body.id;
  assert.equal(
    (await h.owner('PATCH', `${groups}/${id}`, { body: { name: 'two' } })).body.code,
    'mcp_tool_group_exists',
  );
  const first = await h.owner('GET', `${groups}?limit=1`);
  assert.equal(first.body.nextCursor, id);
  assert.equal((await h.owner('GET', `${groups}?limit=1&cursor=${id}`)).body.items[0].id, other);
  assert.equal((await h.visitor('GET', groups)).status, 401);
  const api = await h.owner('POST', keys, { body: { name: 'scripts', expiresAt, mcpToolGroupIds: [id] } });
  assert.equal(api.status, 201);
  assert.deepEqual(api.body.mcpToolGroupIds, [id]);
  assert.deepEqual(names(await h.list(api.body.key)), ['read']);
  const person = await h.addUser({ mcpToolGroupIds: [id] });
  assert.equal(person.status, 201);
  const group = (await h.owner('GET', `${groups}/${id}`)).body;
  assert.deepEqual([group.userCount, group.apiKeyCount], [1, 1]);
  assert.equal(
    (
      await h.owner('PATCH', `${keys}/${api.body.id}`, {
        body: { access: [{ mcpId: h.files.id, toolIds: [h.write.id] }] },
      })
    ).status,
    200,
  );
  assert.deepEqual(names(await h.list(api.body.key)), ['read', 'write']);
  assert.equal((await h.owner('DELETE', `${groups}/${id}`)).status, 204);
  assert.equal((await h.owner('GET', `${groups}/${id}`)).body.code, 'mcp_tool_group_not_found');
  assert.deepEqual((await h.owner('GET', `${users}/${person.body.id}`)).body.mcpToolGroupIds, []);
  assert.deepEqual((await h.owner('GET', `${keys}/${api.body.id}`)).body.mcpToolGroupIds, []);
  assert.deepEqual(names(await h.list(api.body.key)), ['write']);
  const openapi = (await h.owner('GET', '/api/v1/openapi.json')).body;
  assert.ok(openapi.paths[groups].post.requestBody);
});

test('every group mutation requires a fresh browser login', async (t) => {
  const h = await setup(t);
  const { body } = await h.groupsPost('existing');
  h.workos.state.authTime -= 11 * 60;
  const login = await h.logIn();
  assert.equal(login.status, 302);
  const cookie = login.cookies
    .filter(({ value }) => value)
    .map(({ name, value }) => `${name}=${encodeURIComponent(value)}`)
    .join('; ');
  const headers = { cookie, origin: h.url };
  const item = `${groups}/${body.id}`;
  assert.equal((await h.visitor('GET', item, { headers })).status, 200);
  for (const result of [
    await h.visitor('POST', groups, { headers, body: { name: 'new' } }),
    await h.visitor('PATCH', item, { headers, body: { name: 'renamed' } }),
    await h.visitor('DELETE', item, { headers }),
  ]) {
    assert.deepEqual([result.status, result.body.code], [403, 'fresh_login_needed']);
  }
});

test('shared access validation preserves the BE-59 explicit-empty exception', async (t) => {
  const h = await setup(t);
  const omitted = [{ mcpId: h.empty.id }];
  const explicit = [{ mcpId: h.empty.id, toolIds: [] }];
  assert.equal((await h.groupsPost('omit', omitted)).status, 422);
  assert.equal((await h.groupsPost('explicit', explicit)).status, 201);
  assert.equal((await h.groupsPost('future', [{ ...omitted[0], includeFutureTools: true }])).status, 201);
  assert.equal((await h.addUser({ access: omitted })).status, 422);
  assert.equal((await h.addUser({ access: explicit })).status, 201);
  assert.equal((await h.addUser({ mcpIds: [h.files.id], access: [] })).status, 422);
  assert.equal((await h.addUser({ mcpToolGroupIds: ['missing'] }, 'new@example.com')).status, 422);
  assert.equal((await h.addUser({}, 'new@example.com')).status, 422);
  assert.equal((await h.owner('POST', keys, { body: { name: 'empty', expiresAt } })).status, 422);
});

/** Pauses after reading link candidates and before saving the verified local identity. */
function pauseLink(t: TestContext, pause: () => Promise<void>): () => void {
  const unlinked = UserRepository.prototype.unlinked;
  const lookup = t.mock.method(
    UserRepository.prototype,
    'unlinked',
    async function (this: UserRepository, userId?: string, email?: string): ReturnType<typeof unlinked> {
      const candidates = await unlinked.call(this, userId, email);
      await pause();

      return candidates;
    },
  );

  return () => lookup.mock.restore();
}

test('links once across concurrent first requests, saves profile, and uses ID after email changes', async (t) => {
  const h = await setup(t);
  const created = await h.addUser({ mcpIds: [h.files.id] });
  const values = await Promise.all([h.token('one'), h.token('two')]);
  const release = Promise.withResolvers<void>();
  let entered = 0;
  const restore = pauseLink(t, async () => {
    if (++entered === 2) {
      release.resolve();
    }

    await release.promise;
  });

  const timeout = setTimeout(release.resolve, 2_000);
  t.after(() => clearTimeout(timeout));

  await Promise.all(values.map(async (value) => assert.deepEqual(names(await h.list(value)), ['read', 'write'])));
  restore();

  assert.equal(entered, 2);
  const user = (await h.owner('GET', `${users}/${created.body.id}`)).body;
  assert.deepEqual([user.name, user.pictureUrl], ['Listed Person', 'https://example.com/avatar.png']);
  assert.equal(h.events.filter(({ event }) => event === 'user_linked').length, 1);
  assert.equal(h.events.filter(({ event }) => event === 'client_admitted').length >= 2, true);
  const reads = h.profileReads();
  h.person.email = 'changed@example.com';
  h.person.email_verified = false;
  assert.deepEqual(names(await h.list(await h.token('three'))), ['read', 'write']);
  assert.equal(h.profileReads(), reads);
  const existing = (await h.clientRows()).find(({ clientId }) => clientId === 'one')!;
  const path = `${clients}/${existing.id}`;
  assert.equal((await h.owner('PATCH', path, { body: { access: [] } })).body.code, 'client_follows_user');
  assert.equal((await h.owner('PATCH', path, { body: { status: 'revoked', name: 'blocked' } })).status, 200);
  assert.equal((await h.list(values[0]!)).body.code, 'access_denied');
  assert.equal((await h.owner('PATCH', path, { body: { status: 'active' } })).status, 200);
  assert.deepEqual(names(await h.list(values[0]!)), ['read', 'write']);
  assert.equal((await h.owner('DELETE', `${users}/${created.body.id}`)).status, 204);
  assert.ok((await h.clientRows()).every(({ status }) => status === 'revoked'));
});

test('removal during the first verified profile lookup fails closed', async (t) => {
  const h = await setup(t);
  const {
    body: { id },
  } = await h.addUser({ mcpIds: [h.files.id] });
  const token = await h.token('first');
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  t.after(() => resume.resolve());
  pauseLink(t, async () => {
    entered.resolve();
    await resume.promise;
  });

  const first = h.list(token);
  await entered.promise;
  try {
    assert.equal((await h.owner('DELETE', `${users}/${id}`)).status, 204);
  } finally {
    resume.resolve();
  }
  assert.equal((await first).body.code, 'access_denied');
  assert.equal(h.events.filter(({ event }) => event === 'user_linked').length, 0);
  assert.ok((await h.clientRows()).every(({ status }) => status !== 'active'));
});

test('reports only lost client grants and does not recheck unrelated approved profiles', async (t) => {
  const h = await setup(t);
  await seedLegacyClient(h, h.person.id, h.person.email, 'Manual', h.files.id);
  const value = await legacyGrant(t, h, () => h.token('client_claude'));
  const [manual] = await h.clientRows();
  assert.equal(
    (
      await h.owner('PATCH', `${clients}/${manual!.id}`, {
        body: { status: 'active', access: [{ mcpId: h.files.id }] },
      })
    ).status,
    200,
  );
  await h.addUser({ mcpIds: [h.files.id] }, 'unrelated@example.com');
  const reads = h.profileReads();
  const denied = await h.list(value);
  assert.deepEqual([denied.status, denied.body.code], [403, 'access_denied']);
  assert.equal((await h.clientRows())[0]?.status, 'active');
  assert.equal(h.profileReads(), reads);
  const made = await h.addUser({ access: [{ mcpId: h.files.id, toolIds: [h.read.id] }] });
  assert.equal(made.status, 201);
  assert.deepEqual(made.body.replacedAccess, [{ clientId: manual!.id, mcpId: h.files.id, toolIds: [h.write.id] }]);
  assert.deepEqual(names(await h.list(value)), ['read']);
});

test('newly reported tools go only to opted-in user and group grants', async (t) => {
  const h = await setup(t);
  const future = [{ mcpId: h.files.id, toolIds: [h.read.id], includeFutureTools: true }];
  const fixed = [{ mcpId: h.files.id, toolIds: [h.read.id] }];
  const [{ body: groupFuture }, { body: groupFixed }] = [
    await h.groupsPost('future', future),
    await h.groupsPost('fixed', fixed),
  ];
  const userFuture = (await h.addUser({ access: future })).body;
  const userFixed = (await h.addUser({ access: fixed }, 'fixed@example.com')).body;
  h.relay.report([online('files', ['read', 'write', 'added']), online('empty', [])]);
  await waitFor(async () => (await h.owner('GET', `/api/v1/mcps/${h.files.id}/tools`)).body.items.length === 3);
  const newId = (await h.owner('GET', `/api/v1/mcps/${h.files.id}/tools`)).body.items.find(
    ({ name }: { name: string }) => name === 'added',
  ).id;
  for (const [path, expected] of [
    [`${groups}/${groupFuture.id}`, true],
    [`${groups}/${groupFixed.id}`, false],
    [`${users}/${userFuture.id}`, true],
    [`${users}/${userFixed.id}`, false],
  ] as const) {
    const result = await h.owner('GET', path);
    assert.equal(result.body.access[0].toolIds.includes(newId), expected, path);
  }
});

/** Recreates the saved copies and unlinked identity left by an upgrade from 005. */
async function seedLegacyUser(h: Awaited<ReturnType<typeof setup>>): Promise<void> {
  const db = openDatabase(h.paths.database);
  const times = { created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  try {
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto('users')
        .values({ id: 'usr_legacy', email: h.person.email.toLowerCase(), ...times })
        .execute();
      await trx.insertInto('user_mcps').values({ user_id: 'usr_legacy', mcp_id: h.files.id }).execute();
      await trx.insertInto('user_tools').values({ user_id: 'usr_legacy', tool_id: h.read.id }).execute();
      for (const app of ['legacy-one', 'legacy-two']) {
        const id = `crd_${app}`;
        await trx
          .insertInto('credentials')
          .values({
            id,
            type: 'oauth_grant',
            status: 'active',
            name: app,
            user_id: h.person.id,
            client_id: app,
            user_email: app === 'legacy-one' ? h.person.email : 'older@example.com',
            ...times,
          })
          .execute();
        await trx
          .insertInto('credential_mcps')
          .values({ credential_id: id, mcp_id: h.files.id, include_future_tools: 0 })
          .execute();
        await trx.insertInto('credential_tools').values({ credential_id: id, tool_id: h.write.id }).execute();
      }
    });
  } finally {
    await db.destroy();
  }
}

for (const reason of ['email changed', 'email unverified']) {
  test(`legacy client cannot use its saved grants: ${reason}`, async (t) => {
    const h = await setup(t);
    await seedLegacyUser(h);
    if (reason === 'email changed') {
      h.person.email = 'changed@example.com';
    } else {
      h.person.email_verified = false;
    }
    const token = await legacyGrant(t, h, () => h.token('legacy-one'));
    for (const result of [await h.list(token), await h.call(token, 'write')]) {
      assert.deepEqual(
        [result.status, result.body.code ?? (result.body.result && 'tool access granted')],
        [403, 'access_denied'],
      );
    }
  });
}

test('linking clears client groups and a listed client ignores even a reinserted group', async (t) => {
  const h = await setup(t);
  await seedLegacyUser(h);
  const group = await h.groupsPost('writers', [{ mcpId: h.files.id, toolIds: [h.write.id] }]);
  const path = `${clients}/crd_legacy-one`;
  const membership = { credential_id: 'crd_legacy-one', mcp_tool_group_id: group.body.id };
  const db = openDatabase(h.paths.database);
  t.after(() => db.destroy());
  await db.insertInto('credential_mcp_tool_groups').values(membership).execute();

  const token = await h.token('legacy-one');
  assert.deepEqual(names(await h.list(token)), ['read']);
  const remaining = await db
    .selectFrom('credential_mcp_tool_groups')
    .selectAll()
    .where('credential_id', '=', membership.credential_id)
    .execute();
  assert.deepEqual(remaining, []);

  await db.insertInto('credential_mcp_tool_groups').values(membership).execute();
  assert.deepEqual((await h.owner('GET', path)).body.mcpToolGroupIds, []);
  assert.deepEqual(names(await h.list(token)), ['read']);
  assert.equal((await h.call(token, 'write')).body.error.data.code, 'tool_not_found');

  const rejected = await h.owner('PATCH', path, { body: { mcpToolGroupIds: [] } });
  assert.deepEqual([rejected.status, rejected.body.code], [409, 'client_follows_user']);
});

test('creating a listed user reports and clears group-only grants of matching clients', async (t) => {
  const h = await setup(t);
  await seedLegacyClient(h, h.person.id, h.person.email, 'Manual', h.files.id);
  const group = await h.groupsPost('writers', [{ mcpId: h.files.id, toolIds: [h.write.id] }]);
  const path = `${clients}/crd_fixture`;
  const saved = await h.owner('PATCH', path, { body: { mcpToolGroupIds: [group.body.id] } });
  assert.equal(saved.status, 200);

  const made = await h.addUser({ access: [{ mcpId: h.files.id, toolIds: [h.read.id] }] });
  assert.equal(made.status, 201);
  assert.deepEqual(made.body.replacedAccess, [{ clientId: 'crd_fixture', mcpId: h.files.id, toolIds: [h.write.id] }]);
  assert.equal((await h.owner('GET', `${groups}/${group.body.id}`)).body.clientCount, 0);
});

test('linking clears every legacy copy so a status-only unblock cannot restore old grants', async (t) => {
  const h = await setup(t);
  await seedLegacyUser(h);
  const first = await h.token('legacy-one');
  const second = await h.token('legacy-two');
  assert.deepEqual(names(await h.list(first)), ['read']);
  assert.deepEqual(names(await h.list(second)), ['read']);
  const db = openDatabase(h.paths.database);
  const legacyIds = ['crd_legacy-one', 'crd_legacy-two'];
  try {
    assert.deepEqual(
      await db.selectFrom('credential_mcps').select('mcp_id').where('credential_id', 'in', legacyIds).execute(),
      [],
    );
    assert.deepEqual(
      await db.selectFrom('credential_tools').select('tool_id').where('credential_id', 'in', legacyIds).execute(),
      [],
    );
  } finally {
    await db.destroy();
  }
  assert.equal((await h.owner('DELETE', `${users}/usr_legacy`)).status, 204);
  for (const [id, token] of [
    ['crd_legacy-one', first],
    ['crd_legacy-two', second],
  ] as const) {
    assert.equal((await h.list(token)).body.code, 'access_denied');
    const unblocked = await h.owner('PATCH', `${clients}/${id}`, { body: { status: 'active' } });
    assert.equal(unblocked.status, 200);
    assert.deepEqual(unblocked.body.access, []);
    assert.equal((await h.list(token)).body.code, 'access_denied');
  }
});

test('a new client cannot inherit group-only grants from an unverified email', async (t) => {
  const h = await setup(t);
  const group = await h.groupsPost('verified-only', [{ mcpId: h.files.id, toolIds: [h.read.id] }]);
  assert.equal(group.status, 201);
  const { id } = group.body;
  const created = await h.addUser({ mcpToolGroupIds: [id] });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.mcpIds, []);
  assert.equal(
    (await h.owner('PATCH', `${users}/${created.body.id}`, { body: { mcpToolGroupIds: [id] } })).status,
    200,
  );
  for (const event of ['user_created', 'user_changed']) {
    const entry = h.events.find((row) => row.event === event);
    assert.deepEqual(entry?.mcpToolGroupIds, [id]);
    assert.deepEqual(entry?.mcpIds, []);
  }
  h.person.email_verified = false;
  const value = await legacyGrant(t, h, () => h.token('unverified-group-client'));
  const refused = await h.list(value);
  assert.deepEqual([refused.status, refused.body.code], [403, 'access_denied']);
  assert.deepEqual(await h.clientRows(), []);
  assert.equal(
    h.events.some(({ event }) => event === 'user_linked'),
    false,
  );

  h.person.email_verified = true;
  assert.equal((await h.list(value)).body.code, 'access_denied');

  const verified = await h.token('unverified-group-client');
  assert.deepEqual(names(await h.list(verified)), ['read']);
});

test('an unrelated list entry never enables saved client grants or blocks the unlisted client', async (t) => {
  const h = await setup(t);
  assert.equal((await h.addUser({ mcpIds: [h.files.id] }, 'unrelated@example.com')).status, 201);
  const value = await legacyGrant(t, h, () => h.token('client_claude'));
  const denied = await h.list(value);
  assert.deepEqual([denied.status, denied.body.code], [403, 'access_denied']);
  assert.deepEqual(await h.clientRows(), []);

  await seedLegacyClient(h, h.person.id, h.person.email, 'Manual', h.files.id);
  const client = (await h.clientRows())[0]!;
  const approved = await h.owner('PATCH', `${clients}/${client.id}`, {
    body: {
      status: 'active',
      access: [{ mcpId: h.files.id, toolIds: [h.write.id] }],
    },
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.listedUserId, null);
  const reads = h.profileReads();
  assert.equal((await h.list(value)).body.code, 'access_denied');
  assert.equal((await h.call(value, 'write')).body.code, 'access_denied');
  assert.equal((await h.call(value, 'read')).body.code, 'access_denied');
  assert.deepEqual(await h.clientRows(), [approved.body]);
  assert.equal(h.profileReads(), reads);
});

test('legacy sibling with an older email links when it calls first and WorkOS verifies the listed email', async (t) => {
  const h = await setup(t);
  await seedLegacyUser(h);
  const token = await h.token('legacy-two');
  const result = await h.list(token);
  assert.equal(result.status, 200);
  assert.deepEqual(names(result), ['read']);
  assert.equal((await h.clientRows()).find(({ clientId }) => clientId === 'legacy-two')?.listedUserId, 'usr_legacy');
});

test('legacy sibling with an older email gets denied when it calls first and WorkOS has not verified the listed email', async (t) => {
  const h = await setup(t);
  await seedLegacyUser(h);
  h.person.email_verified = false;
  const token = await legacyGrant(t, h, () => h.token('legacy-two'));
  const result = await h.list(token);
  assert.deepEqual([result.status, result.body.code ?? (result.body.result && names(result))], [403, 'access_denied']);
  const call = await h.call(token, 'write');
  assert.deepEqual([call.status, call.body.code], [403, 'access_denied']);
  assert.equal((await h.clientRows()).find(({ clientId }) => clientId === 'legacy-two')?.listedUserId, null);
});

test('compares saved access without regard to order and rejects stale group or membership snapshots', async (t) => {
  const h = await setup(t);
  const pathA = `${groups}/${(await h.groupsPost('snapshot-a')).body.id}`;
  const a = pathA.split('/').at(-1)!;
  const b = (await h.groupsPost('snapshot-b')).body.id;
  const c = (await h.groupsPost('snapshot-c')).body.id;
  const access = [
    { mcpId: h.files.id, toolIds: [h.read.id, h.write.id], includeFutureTools: false },
    { mcpId: h.empty.id, toolIds: [], includeFutureTools: true },
  ];
  const ordered = await h.owner('PATCH', pathA, { body: { access } });
  assert.equal(ordered.status, 200);
  const expectedAccess = access.toReversed().map((entry) => ({ ...entry, toolIds: entry.toolIds.toReversed() }));
  assert.equal((await h.owner('PATCH', pathA, { body: { expectedAccess, access: [] } })).status, 200);
  const stale = await h.owner('PATCH', pathA, { body: { expectedAccess, access, name: 'not-saved' } });
  assert.deepEqual(
    [stale.status, stale.body.code, stale.body.detail],
    [409, 'resource_changed', 'Access changed since it was read. Read it again and try again.'],
  );
  const after = await h.owner('GET', pathA);
  assert.deepEqual([after.body.name, after.body.access], ['snapshot-a', []]);

  const user = await h.addUser({ mcpToolGroupIds: [a, b] });
  const key = await h.owner('POST', keys, { body: { name: 'snapshot', expiresAt, mcpToolGroupIds: [a, b] } });
  assert.equal(user.status, 201);
  assert.equal(key.status, 201);
  const paths = [`${users}/${user.body.id}`, `${keys}/${key.body.id}`];
  for (const path of paths) {
    const winner = await h.owner('PATCH', path, { body: { expectedMcpToolGroupIds: [b, a], mcpToolGroupIds: [a, c] } });
    assert.equal(winner.status, 200);
    const loser = await h.owner('PATCH', path, { body: { expectedMcpToolGroupIds: [a, b], mcpToolGroupIds: [b] } });
    assert.deepEqual([loser.status, loser.body.code], [409, 'resource_changed']);
    const legacy = await h.owner('PATCH', path, { body: { mcpToolGroupIds: [a, c] } });
    assert.equal(legacy.status, 200);
  }
  assert.equal((await h.owner('DELETE', pathA)).status, 204);
  for (const path of paths) {
    const removed = await h.owner('PATCH', path, { body: { expectedMcpToolGroupIds: [a, c], mcpToolGroupIds: [] } });
    assert.deepEqual([removed.status, removed.body.code], [409, 'resource_changed']);
    assert.deepEqual((await h.owner('GET', path)).body.mcpToolGroupIds, [c]);
  }
  const missing = await h.owner('PATCH', pathA, { body: { expectedAccess, access: [] } });
  assert.deepEqual([missing.status, missing.body.code], [404, 'mcp_tool_group_not_found']);
});
