import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import type { PluginTransformQueryArgs, RootOperationNode } from 'kysely';
import { McpToolGroupRepository } from './mcp-tool-group-repository.ts';

const groups = '/api/v1/mcp-tool-groups';
const mcps = '/api/v1/mcps';
const enable = { link: { enabled: true } };
const disable = { link: { enabled: false } };

type Hub = Awaited<ReturnType<typeof startTestHub>>;
type Response = Awaited<ReturnType<Hub['owner']>>;

interface Fixture {
  hub: Hub;
  settings: SettingsRepository;
  path: string;
  first: string;
  second: string;
  created: Response['body'];
  patch: (body: object) => Promise<Response>;
}

/** Creates two hidden MCPs on distinct Relays and a group with the first member. */
async function setup(
  t: TestContext,
  secondName: string = 'logs',
  domain: string = 'hub.example.com',
): Promise<Fixture> {
  const hub = await startTestHub(t);
  await hub.connectRelay('west', [online('files', ['read'])]);
  await hub.connectRelay('east', [online(secondName, ['read'])]);

  const db = openDatabase(hub.paths.database);
  t.after(() => db.destroy());
  const settings = new SettingsRepository(db);
  if (domain) {
    const saved = await settings.find('hub');
    assert.ok(saved && typeof saved === 'object');

    await settings.save('hub', { ...saved, publicUrl: `https://${domain}` });
  }

  const [first, second] = (await hub.owner('GET', mcps)).body.items;
  const response = await hub.owner('POST', groups, { body: { name: 'team', access: [{ mcpId: first.id }] } });
  assert.equal(response.status, 201);

  const path = `${groups}/${response.body.id}`;

  return {
    hub,
    settings,
    path,
    first: first.id,
    second: second.id,
    created: response.body,
    patch: (body: object): Promise<Response> => hub.owner('PATCH', path, { body }),
  };
}

test('first enable uses the group name and logs the address; rename and reactivation preserve it', async (t) => {
  const { created, patch, hub, path, first } = await setup(t);
  assert.equal(created.label, null);
  assert.deepEqual(created.link, { enabled: false, hostname: null, url: null });
  assert.deepEqual(created.prefixes, [{ mcpId: first, prefix: 'files' }]);
  assert.deepEqual(created.hiddenMcpIds, [first]);

  const link = { enabled: true, hostname: 'mcp-team.example.com', url: 'https://mcp-team.example.com/mcp' };
  const result = await patch({ ...enable, label: '  My team  ' });

  assert.deepEqual(result.body.link, link);
  assert.equal(result.body.label, 'My team');
  const event = hub.events.find((entry) => entry.event === 'mcp_tool_group_changed');
  assert.deepEqual([event?.linkEnabled, event?.linkHostname], [true, link.hostname]);

  assert.deepEqual((await patch({ name: 'renamed' })).body.link, link);
  assert.deepEqual((await patch(disable)).body.link, { ...link, enabled: false });
  const restored = await patch({ ...enable, label: null });

  assert.deepEqual(restored.body.link, link);
  assert.equal(restored.body.label, null);
  assert.deepEqual((await hub.owner('GET', path)).body, restored.body);
  assert.deepEqual((await hub.owner('GET', groups)).body.items, [restored.body]);
});

test('live slug changes require a separate disable; the same slug and legacy PATCH work', async (t) => {
  const { hub, created, patch } = await setup(t);
  // "access group" is the old name of "MCP tool group" (BE-90).
  const legacy = `/api/v1/access-groups/${created.id}`;
  const result = await hub.owner('PATCH', legacy, { body: { link: { enabled: true, slug: 'custom' } } });
  assert.equal(result.body.link.hostname, 'mcp-custom.example.com');

  for (const link of [{ slug: 'new' }, { enabled: false, slug: 'new' }]) {
    const refused = await patch({ link });

    assert.deepEqual([refused.status, refused.body.code], [409, 'link_enabled']);
    assert.match(refused.body.detail, /disable the link first/i);
  }

  assert.deepEqual((await patch({ link: { slug: 'custom' } })).body.link, result.body.link);
  assert.equal((await patch(disable)).status, 200);
  assert.equal((await patch({ link: { slug: 'new' } })).body.link.hostname, 'mcp-new.example.com');
  assert.equal((await patch(enable)).body.link.hostname, 'mcp-new.example.com');
});

test('PATCH validates strict link, prefix and label fields without extending POST', async (t) => {
  const { hub, patch, first } = await setup(t);

  for (const body of [
    { label: '  ' },
    { label: 'a\u0085b' },
    { label: 'a\nb' },
    { label: 'a'.repeat(101) },
    { link: { enabled: 1 } },
    { link: { extra: true } },
    { link: { slug: 'bad_slug' } },
    { prefixes: [{ mcpId: first, prefix: 'bad_prefix' }] },
  ]) {
    const result = await patch(body);

    assert.equal(result.status, 422, JSON.stringify(body));
  }

  for (const fields of [enable, { label: 'title' }, { prefixes: [] }]) {
    const result = await hub.owner('POST', groups, { body: { name: 'other', ...fields } });

    assert.equal(result.status, 422);
  }

  const label = 'x'.repeat(100);
  assert.equal((await patch({ label: ` ${label} ` })).body.label, label);
});

test('a hidden MCP reserves its address against a group and a failed claim releases the queue', async (t) => {
  const { hub, first, patch } = await setup(t);
  const hidden = await hub.owner('PATCH', `${mcps}/${first}`, { body: { hostname: 'mcp-team.example.com' } });
  assert.equal(hidden.body.exposed, false);

  const result = await patch(enable);

  assert.deepEqual([result.status, result.body.code], [409, 'hostname_taken']);
  assert.equal((await patch({ link: { enabled: true, slug: 'free' } })).status, 200);
});

test('a disabled link reserves its address against MCPs and other groups', async (t) => {
  const { hub, first, patch } = await setup(t);
  assert.equal((await patch(enable)).status, 200);
  const { hostname } = (await patch(disable)).body.link;
  const other = await hub.owner('POST', groups, { body: { name: 'other' } });

  const mcp = await hub.owner('PATCH', `${mcps}/${first}`, { body: { hostname } });
  const group = await hub.owner('PATCH', `${groups}/${other.body.id}`, { body: { link: { slug: 'team' } } });

  for (const result of [mcp, group]) {
    assert.deepEqual([result.status, result.body.code], [409, 'hostname_taken']);
  }
});

test('a link cannot take the Hub address', async (t) => {
  const { patch } = await setup(t, 'logs', 'mcp-team.example.com');

  const result = await patch(enable);

  assert.deepEqual([result.status, result.body.code], [409, 'hostname_taken']);
});

test('missing settings prevent first activation and reactivation', async (t) => {
  const { patch, settings, hub } = await setup(t);
  const other = await hub.owner('POST', groups, { body: { name: 'other' } });
  assert.equal((await patch(enable)).status, 200);
  assert.equal((await patch(disable)).status, 200);

  await settings.delete('hub');

  for (const result of [
    await patch(enable),
    await hub.owner('PATCH', `${groups}/${other.body.id}`, { body: enable }),
  ]) {
    assert.deepEqual([result.status, result.body.code], [409, 'setup_needed']);
  }
});

test('simultaneous MCP and group hostname claims produce exactly one persisted winner', async (t) => {
  const { hub, first, patch, path } = await setup(t);
  const hostname = 'mcp-team.example.com';
  const target = `${mcps}/${first}`;

  const results = await Promise.all([hub.owner('PATCH', target, { body: { hostname } }), patch(enable)]);

  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
  assert.equal(results.find(({ status }) => status === 409)?.body.code, 'hostname_taken');
  const stored = [(await hub.owner('GET', target)).body.hostname, (await hub.owner('GET', path)).body.link.hostname];
  assert.deepEqual(
    stored,
    results.map(({ status }) => (status === 200 ? hostname : null)),
  );
});

test('equal hidden MCP names block activation until a prefix resolves the conflict', async (t) => {
  const { first, second, patch } = await setup(t, 'files');
  const access = [{ mcpId: first }, { mcpId: second }];
  assert.equal((await patch({ access })).status, 200);

  const rejected = await patch(enable);

  assert.deepEqual([rejected.status, rejected.body.code], [409, 'prefix_not_unique']);
  assert.match(rejected.body.detail, /files/);
  const fixed = await patch({ ...enable, prefixes: [{ mcpId: second, prefix: 'east' }] });
  assert.equal(fixed.body.link.enabled, true);
  assert.deepEqual(fixed.body.hiddenMcpIds.sort(), [first, second].sort());

  const reset = await patch({ prefixes: [{ mcpId: second, prefix: null }] });
  assert.deepEqual([reset.status, reset.body.code], [409, 'prefix_not_unique']);
});

test('an access collision rolls back metadata and grants; a single combined edit can fix it', async (t) => {
  const { hub, first, second, patch, path } = await setup(t, 'files');
  const before = await patch(enable);
  const access = [{ mcpId: first }, { mcpId: second }];

  const rejected = await patch({ name: 'renamed', label: 'changed', access });

  assert.deepEqual([rejected.status, rejected.body.code], [409, 'prefix_not_unique']);
  assert.deepEqual((await hub.owner('GET', path)).body, before.body);
  assert.equal((await patch({ access, prefixes: [{ mcpId: second, prefix: 'east' }] })).status, 200);
});

test('prefix edits are partial, survive retained membership and disappear on removal or reset', async (t) => {
  const { hub, first, second, patch, path } = await setup(t);
  const access = [{ mcpId: first }, { mcpId: second }];
  const custom = { mcpId: first, prefix: 'west' };
  assert.deepEqual((await patch({ prefixes: [custom] })).body.prefixes, [custom]);

  const added = await patch({ access, prefixes: [{ mcpId: second, prefix: 'east' }] });

  const expected = [custom, { mcpId: second, prefix: 'east' }].sort((a, b) => a.mcpId.localeCompare(b.mcpId));
  assert.deepEqual(added.body.prefixes, expected);

  const removed = await patch({ access: [{ mcpId: first }] });
  assert.deepEqual(removed.body.prefixes, [custom]);

  const restored = await patch({ access });
  const retained = expected.map((entry) => (entry.mcpId === second ? { mcpId: second, prefix: 'logs' } : entry));
  assert.deepEqual(restored.body.prefixes, retained);

  const reset = await patch({ prefixes: [{ mcpId: first, prefix: null }] });
  assert.deepEqual(
    reset.body.prefixes,
    retained.map((entry) => (entry.mcpId === first ? { mcpId: first, prefix: 'files' } : entry)),
  );

  await hub.expose('files');
  assert.deepEqual((await hub.owner('GET', path)).body.hiddenMcpIds, [second]);
});

test('list uses four reads for one or many groups and stores only nondefault overrides', async (t) => {
  const { hub, first, patch, created } = await setup(t);
  const db = openDatabase(hub.paths.database);
  t.after(() => db.destroy());

  let reads = 0;
  const measured = db.withPlugin({
    /** Counts each select submitted by the repository. */
    transformQuery({ node }: PluginTransformQueryArgs): RootOperationNode {
      if (node.kind === 'SelectQueryNode') {
        reads++;
      }

      return node;
    },
    transformResult: async ({ result }) => result,
  });
  const repository = new McpToolGroupRepository(measured);

  assert.equal((await repository.list()).length, 1);
  assert.equal(reads, 4);

  const other = await hub.owner('POST', groups, { body: { name: 'other', access: [{ mcpId: first }] } });
  assert.equal(other.status, 201);
  assert.equal((await patch({ prefixes: [{ mcpId: first, prefix: 'west' }] })).status, 200);

  reads = 0;
  const listed = await repository.list();
  assert.equal(reads, 4);
  assert.deepEqual(
    listed.map(({ prefixes }) => prefixes),
    [[{ mcpId: first, prefix: 'files' }], [{ mcpId: first, prefix: 'west' }]],
  );
  assert.deepEqual((await hub.owner('GET', groups)).body.items, listed);

  const overrides = db.selectFrom('mcp_tool_group_prefixes').selectAll();
  assert.deepEqual(await overrides.execute(), [{ mcp_tool_group_id: created.id, mcp_id: first, prefix: 'west' }]);

  assert.equal((await patch({ prefixes: [{ mcpId: first, prefix: 'files' }] })).status, 200);
  assert.deepEqual(await overrides.execute(), []);
});

test('duplicate and nonmember prefix entries return field errors and roll back the whole PATCH', async (t) => {
  const { first, second, patch, hub, path, created } = await setup(t);
  const entry = { mcpId: first, prefix: 'one' };

  for (const change of [
    { prefixes: [entry, entry] },
    { prefixes: [entry, { mcpId: second, prefix: 'other' }] },
    { access: [], prefixes: [entry] },
  ]) {
    const result = await patch({ ...enable, label: 'changed', ...change });

    assert.deepEqual(
      [result.status, result.body.code, result.body.errors[0].field],
      [422, 'validation_failed', 'prefixes'],
    );
    assert.deepEqual((await hub.owner('GET', path)).body, created);
  }

  const stale = await patch({ ...enable, expectedAccess: [] });
  assert.deepEqual([stale.status, stale.body.code], [409, 'resource_changed']);
  assert.deepEqual((await hub.owner('GET', path)).body, created);
});

/** Sends a group change using a browser session rather than the local owner endpoint. */
async function browserPatch(hub: Hub, path: string, body: object): Promise<Response> {
  const login = await hub.logIn();
  assert.equal(login.status, 302);
  const cookie = login.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ');

  return hub.visitor('PATCH', path, { headers: { cookie, origin: hub.url }, body });
}

test('a fresh delegate needs manage to enable a link and cannot grant unheld access', async (t) => {
  const { hub, path, created, second } = await setup(t, 'logs', '');
  const email = 'delegate@example.com';
  const user = await hub.owner('POST', '/api/v1/users', { body: { email, mcpToolGroupIds: [created.id] } });
  assert.equal(user.status, 201);
  const role = await hub.owner('POST', '/api/v1/roles', {
    body: { name: 'manager', actions: ['mcp_tool_groups.manage'] },
  });
  assert.equal(role.status, 201);
  hub.workos.state.user = { id: 'user_delegate', email, email_verified: true };
  hub.workos.state.authTime = Math.floor(Date.now() / 1000);

  assert.equal((await browserPatch(hub, path, enable)).status, 403);
  const assigned = await hub.owner('PUT', `/api/v1/users/${user.body.id}/role`, { body: { roleId: role.body.id } });
  assert.equal(assigned.status, 200);

  const enabled = await browserPatch(hub, path, enable);
  assert.equal(enabled.body.link.enabled, true);
  const refused = await browserPatch(hub, path, { ...disable, access: [{ mcpId: second }] });
  assert.deepEqual([refused.status, refused.body.code], [403, 'access_not_held']);
  assert.deepEqual((await hub.owner('GET', path)).body, enabled.body);
});

test('a stale owner login cannot change link settings', async (t) => {
  const { hub, path, created } = await setup(t, 'logs', '');
  hub.workos.state.authTime -= 11 * 60;

  const stale = await browserPatch(hub, path, enable);

  assert.deepEqual([stale.status, stale.body.code], [403, 'fresh_login_needed']);
  assert.deepEqual((await hub.owner('GET', path)).body, created);
});
