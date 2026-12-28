import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Role } from '@exposemcp/hub/modules/roles/role-schemas.ts';
import { startCliHub } from '@exposemcp/hub/testing/start-cli-hub.ts';
import { OwnerApi } from './owner-api.ts';
import { roleCommands } from './role-commands.ts';

test('lists the canonical actions with descriptions and inclusions', async (t) => {
  const { cli } = await startCliHub(t);
  const result = await cli('roles actions');
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trimEnd().split('\n').length, 18);
  assert.match(
    result.stdout,
    /^mcps\.configure\tAdd MCPs and read, change or remove their configuration\tmcps\.read$/m,
  );
  assert.match(result.stdout, /^relays\.read\tRead Relays\tnone$/m);
  assert.match(result.stdout, /^roles\.assign\tAssign roles to users\troles\.read$/m);
});

test('creates, lists, changes and removes roles; warns for the saved actions', async (t) => {
  const { cli } = await startCliHub(t);
  assert.equal((await cli('roles list')).stdout.trim(), 'There are no custom roles yet.');
  const created = await cli('roles create operator --action mcps.configure --action relays.manage');
  assert.equal(created.code, 0, created.stderr);
  assert.match(created.stdout, /^Created the role "operator"\.$/m);
  assert.match(created.stdout, /^Warning: mcps\.configure can start programs on a Relay with management level all\./m);
  assert.match(
    created.stdout,
    /^Warning: relays\.manage can pair another machine as a Relay\. That machine then receives the calls to its MCPs\.$/m,
  );
  const listing = await cli('roles list');
  assert.equal(listing.code, 0);
  assert.match(listing.stdout, /^operator\t0\tmcps\.configure, relays\.manage\trol_[a-f0-9-]+$/m);
  const renamed = await cli('roles change operator --name helper --json');
  assert.equal(renamed.code, 0, renamed.stderr);
  assert.deepEqual(JSON.parse(renamed.stdout).actions, ['mcps.configure', 'relays.manage']);
  assert.match(renamed.stderr, /^Warning: mcps\.configure /m);
  assert.match(renamed.stderr, /^Warning: relays\.manage /m);
  const changed = await cli('roles change helper --action activity.read');
  assert.equal(changed.code, 0, changed.stderr);
  assert.equal(
    changed.stdout.trim(),
    'Changed the role "helper".\nAdded: activity.read\nRemoved: mcps.configure, relays.manage',
  );
  const removed = await cli('roles remove helper');
  assert.equal(removed.code, 0);
  assert.equal(removed.stdout.trim(), 'Removed the role "helper".');
  t.diagnostic(`${created.stdout}${listing.stdout}${changed.stdout}${removed.stdout}`.trimEnd());
});

test('assigns a role by ID, shows it, refuses deleting it while in use, and removes the assignment', async (t) => {
  const { cli } = await startCliHub(t);
  const group = await cli('mcp-tool-groups create members');
  assert.equal(group.code, 0, group.stderr);
  const created = await cli('users allow person@example.com --mcp-tool-group members');
  assert.equal(created.code, 0, created.stderr);
  const role = await cli('roles create reader --action activity.read --json');
  assert.equal(role.code, 0, role.stderr);
  const assigned = await cli(`users role Person@example.com --role ${JSON.parse(role.stdout).id}`);
  assert.equal(assigned.code, 0, assigned.stderr);
  assert.equal(assigned.stdout.trim(), 'person@example.com now has the role "reader".');
  assert.match((await cli('users list')).stdout, /^person@example\.com\t.*\treader$/m);
  assert.match((await cli('users show person@example.com')).stdout, /^Role: reader$/m);
  assert.match((await cli('roles list')).stdout, /^reader\t1\tactivity\.read\trol_/m);
  const inUse = await cli('roles remove reader');
  assert.equal(inUse.code, 1);
  assert.match(inUse.stderr, /assigned to 1 person.*role_in_use/);
  const removed = await cli('users role person@example.com --none');
  assert.equal(removed.code, 0, removed.stderr);
  assert.equal(removed.stdout.trim(), 'person@example.com now has no custom role.');
  assert.match((await cli('users show person@example.com')).stdout, /^Role: no custom role$/m);
  t.diagnostic(`${assigned.stdout}${removed.stdout}`.trimEnd());
});

test('reports action, option, role name and lookup errors', async (t) => {
  const { cli } = await startCliHub(t);
  for (const [command, expected] of [
    ['roles create reader', /Add at least one action with --action/],
    [
      'roles create reader --action unknown.read',
      /Unknown action "unknown\.read"\. Valid actions: relays\.read.*roles\.assign/,
    ],
    ['roles change reader --action invalid', /Unknown action "invalid"\. Valid actions:/],
    ['roles change reader', /Give --name or at least one --action/],
    ['roles remove missing', /There is no role named "missing"/],
    ['roles create owner --action roles.read', /reserved role names.*validation_failed/i],
    ['users role person@example.com', /Use exactly one of --role <role> or --none/],
    ['users role person@example.com --role reader --none', /Use exactly one of --role <role> or --none/],
  ] as const) {
    const result = await cli(command);
    assert.equal(result.code, 1, command);
    assert.match(result.stderr, expected, command);
  }
});

test('roles change sends the original action choices so an intervening save is refused', async (t) => {
  const { cli, paths } = await startCliHub(t);
  const created = await cli('roles create reader --action roles.read --json');
  assert.equal(created.code, 0, created.stderr);
  const role: Role = JSON.parse(created.stdout);
  const api = new OwnerApi(paths.ownerSocket);
  const list = api.list.bind(api);
  t.mock.method(api, 'list', async (path: string): Promise<Role[]> => {
    const saved = await list<Role>(path);
    await api.call('PATCH', `/api/v1/roles/${role.id}`, { actions: ['activity.read'] });
    return saved;
  });
  await assert.rejects(
    roleCommands['roles change']!.run({ api, paths, args: ['reader'], options: { action: ['clients.read'] } }),
    /resource_changed/,
  );
  assert.deepEqual((await api.call<Role>('GET', `/api/v1/roles/${role.id}`)).actions, ['activity.read']);
});

test('role output strips terminal controls from API names and action text', async (t) => {
  const { paths } = await startCliHub(t);
  const api = new OwnerApi(paths.ownerSocket);
  t.mock.method(api, 'list', async () => [
    { id: 'rol_fixture', name: 'line\n\x1b[31mred', actions: ['future\nread'], userCount: 1 },
  ]);
  const output = await roleCommands['roles list']!.run({ api, paths, args: [], options: {} });
  assert.equal(output.text, 'line red\t1\tfuture read\trol_fixture');
});
