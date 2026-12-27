import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { startGroupCliHub } from '@exposemcp/hub/testing/start-cli-hub.ts';
import { accessGroupCommands } from './access-group-commands.ts';
import { OwnerApi } from './owner-api.ts';

test('manages an access group from the CLI and enforces it on the next client request', async (t) => {
  const { run, list } = await startGroupCliHub(t);
  await run('access-groups create readers');
  await run('access-groups allow readers --mcp files --tool read');
  await run('access-groups create enrollment');
  await run('users allow reader@example.com --access-group enrollment');
  await run('access-groups assign readers --user Reader@example.com');
  const before = await run('users show reader@example.com');
  assert.match(before, /^files\tread\tgroup readers$/m);
  const ready = await list();
  assert.equal(ready.status, 200);
  assert.deepEqual(
    ready.body.result.tools.map(({ name }: { name: string }) => name),
    ['read'],
  );
  const listing = await run('access-groups list');
  assert.match(listing, /^readers\tfiles\t1 user\t0 API keys\tagr_/m);
  const group = await run('access-groups show readers');
  assert.match(group, /^files\tread\tfuture tools: no$/m);
  assert.match(group, /^Users: reader@example\.com$/m);
  const user = await run('users show reader@example.com');
  assert.match(user, /^Name: Test Reader$/m);
  assert.match(user, /^Claude\tactive\tcrd_/m);
  assert.match(user, /^files\tread\tgroup readers$/m);
  const json = JSON.parse(await run('users show reader@example.com --json'));
  assert.deepEqual(json.tools[0].sources, [
    {
      type: 'access_group',
      accessGroupId: json.accessGroups.find(({ name }: { name: string }) => name === 'readers').id,
    },
  ]);
  await run('access-groups disallow readers --mcp files');
  assert.equal((await list()).body.code, 'access_denied');
  const removed = await run('access-groups remove readers');
  assert.match(removed, /^Users: reader@example\.com$/m);
  assert.match(await run('users list'), /enrollment/);
  for (const [command, output] of [
    ['access-groups list', listing],
    ['access-groups show', group],
    ['users show', user],
    ['access-groups remove', removed],
  ]) {
    t.diagnostic(`${command}\n${output}`);
  }
});

test('group changes preserve other MCPs and assignments, including group-only API keys', async (t) => {
  const { run, list } = await startGroupCliHub(t);
  const a = JSON.parse(await run('access-groups create alpha --json'));
  const b = JSON.parse(await run('access-groups create beta --json'));
  await run('access-groups allow alpha --mcp files --mcp reports');
  await run('access-groups allow alpha --mcp files --tool read --future-tools');
  const group = await run('access-groups show alpha');
  assert.match(group, /^files\tread\tfuture tools: yes$/m);
  assert.match(group, /^reports\tview\tfuture tools: no$/m);
  await run('users allow reader@example.com --access-group beta');
  await run('access-groups assign alpha --user reader@example.com');
  const repeated = JSON.parse(await run('access-groups assign alpha --user reader@example.com --json'));
  assert.deepEqual(repeated.accessGroupIds.sort(), [a.id, b.id].sort());
  const user = JSON.parse(await run('access-groups unassign alpha --user reader@example.com --json'));
  assert.deepEqual(user.accessGroupIds, [b.id]);
  const key = JSON.parse(await run('keys create script --days 2 --access-group alpha --json'));
  assert.deepEqual(key.access, []);
  assert.deepEqual(key.accessGroupIds, [a.id]);
  assert.equal((await list(key.key)).status, 200);
  assert.match(await run('keys list'), /\talpha\t\d{4}-\d{2}-\d{2}T[^\t\n]+Z$/m);
  const withBoth = JSON.parse(await run('access-groups assign beta --key script --json'));
  assert.deepEqual(withBoth.accessGroupIds.sort(), [a.id, b.id].sort());
  const withOne = JSON.parse(await run('access-groups unassign beta --key script --json'));
  assert.deepEqual(withOne.accessGroupIds, [a.id]);
  assert.match(await run('access-groups show alpha'), /API keys: script/);
});

test('users allow adds groups without replacing direct access and replaces direct access without removing groups', async (t) => {
  const { run } = await startGroupCliHub(t);
  const a = JSON.parse(await run('access-groups create alpha --json'));
  const b = JSON.parse(await run('access-groups create beta --json'));
  const direct = JSON.parse(
    await run('users allow reader@example.com --mcp files --tool read --future-tools --access-group alpha --json'),
  );
  const updated = JSON.parse(await run('users allow reader@example.com --access-group beta --json'));
  assert.deepEqual(updated.access, direct.access);
  assert.deepEqual(updated.accessGroupIds.sort(), [a.id, b.id].sort());
  assert.match(await run('users show reader@example.com'), /Future tools \(MCP, source\):\nfiles\tdirect/);
  const replaced = JSON.parse(await run('users allow reader@example.com --mcp reports --json'));
  assert.deepEqual(replaced.accessGroupIds.sort(), [a.id, b.id].sort());
  assert.equal(replaced.access.length, 1);
  assert.notEqual(replaced.mcpIds[0], direct.mcpIds[0]);
});

test('warns by name about replaced access and only changes status and rememberApp for listed clients', async (t) => {
  const { cli, run, list } = await startGroupCliHub(t);
  assert.equal((await list()).body.code, 'client_not_approved');
  const [pending] = JSON.parse(await run('clients list --json'));
  await run(`clients approve ${pending.id} --mcp files`);
  const output = await run('users allow reader@example.com --mcp files --tool read');
  const warning = output.split('\n').find((line) => line.startsWith('Warning:'));
  assert.equal(warning, 'Warning: client "Claude" lost tools on MCP "files": write.');
  t.diagnostic(warning);
  assert.equal((await list()).status, 200);
  assert.match(await run('clients list'), /follows the user/);
  await run(`clients revoke ${pending.id}`);
  for (const command of [
    `clients approve ${pending.id} --mcp files`,
    `clients approve ${pending.id} --tool read`,
    `clients approve ${pending.id} --future-tools`,
    `clients access ${pending.id} --mcp files`,
  ]) {
    const rejected = await cli(command);
    assert.equal(rejected.code, 1);
    assert.equal(rejected.stderr.trim(), 'This client follows a user. Change its access with "hub users allow".');
  }
  assert.equal((await list()).body.code, 'access_denied');
  assert.match(await run(`clients approve ${pending.id} --remember-app`), /uses the access of the user/);
  assert.equal((await list()).status, 200);
  assert.equal(JSON.parse(await run('clients list --json'))[0].rememberApp, true);
});

test('lists the new commands and rejects invalid access group options', async (t) => {
  const { cli, run } = await startGroupCliHub(t);
  await run('access-groups create readers');
  const help = await run('help');
  for (const command of ['list', 'show', 'create', 'allow', 'disallow', 'assign', 'unassign', 'remove']) {
    assert.ok(help.includes(`hub access-groups ${command}`));
  }
  assert.match(help, /hub users show/);
  assert.match(help, /--mcp replaces all direct access and keeps the groups/);
  assert.match(help, /--access-group adds groups and keeps direct access/);
  for (const [command, error] of [
    ['access-groups allow readers', /at least one MCP/],
    ['access-groups allow readers --mcp files --mcp reports --tool read', /--tool works only with one --mcp/],
    ['access-groups allow readers --mcp files --tool missing', /no tool named "missing"/],
    ['access-groups disallow readers', /at least one MCP/],
    ['access-groups disallow readers --mcp files --tool read', /Use only --mcp/],
    ['access-groups disallow readers --mcp files --future-tools', /Use only --mcp/],
    ['access-groups list --access-group readers', /Unknown option/],
    ['access-groups show readers --user reader@example.com', /only with access-groups assign or unassign/],
    ['access-groups disallow readers --mcp files', /not in the access group/],
    ['access-groups assign readers', /exactly one/],
    ['access-groups assign readers --user reader@example.com --key script', /exactly one/],
    ['access-groups unassign readers', /exactly one/],
    ['access-groups unassign readers --user reader@example.com --key script', /exactly one/],
    ['users allow reader@example.com --access-group readers --tool read', /--tool needs --mcp/],
    ['users allow reader@example.com --access-group readers --future-tools', /--future-tools needs --mcp/],
    ['users allow reader@example.com --mcp files --mcp reports --tool read', /--tool works only with one --mcp/],
    ['users allow reader@example.com --access-group missing', /no access group named "missing"/],
    ['keys create script --days 2 --access-group readers --tool read', /--tool needs --mcp/],
    ['keys create script --days 2 --access-group readers --future-tools', /--future-tools needs --mcp/],
  ] as const) {
    const { code, stderr } = await cli(command);
    assert.equal(code, 1, command);
    assert.match(stderr, error, command);
  }
});

test('access group commands send the snapshot they read and do not retry conflicts', async (t) => {
  const api = new OwnerApi('unused');
  const access = [{ mcpId: 'mcp_files', toolIds: ['tool_read'], includeFutureTools: false }];
  const group = { id: 'agr_editing', name: 'editing', access };
  const user = { id: 'usr_editing', email: 'reader@example.com', accessGroupIds: ['agr_first'] };
  const key = { id: 'crd_editing', name: 'script', accessGroupIds: ['agr_first', group.id] };
  const lists: Record<string, object[]> = {
    '/api/v1/access-groups': [group],
    '/api/v1/users': [user],
    '/api/v1/api-keys': [key],
    '/api/v1/mcps': [{ id: 'mcp_files', name: 'files' }],
  };
  t.mock.method(api, 'list', async (path: string): Promise<object[]> => lists[path] ?? []);
  const conflict = new Error('Access changed since it was read. Read it again and try again.');
  const call = t.mock.method(api, 'call', async (method: string, _path: string, _body?: object): Promise<object> => {
    if (method === 'GET') {
      return group;
    }
    throw conflict;
  });
  for (const [action, options] of [
    ['allow', { mcp: ['files'] }],
    ['disallow', { mcp: ['files'] }],
    ['assign', { user: user.email }],
    ['unassign', { key: key.name }],
  ] as const) {
    const inputOptions = 'mcp' in options ? { mcp: [...options.mcp] } : options;
    await assert.rejects(
      accessGroupCommands[`access-groups ${action}`]!.run({
        api,
        args: [group.name],
        options: inputOptions,
        paths: hubPaths('unused'),
      }),
      (error) => error === conflict,
    );
  }
  const patches = call.mock.calls.filter(({ arguments: [method] }) => method === 'PATCH');
  assert.deepEqual(
    patches.map(({ arguments: [, path, body] }) => [path, body]),
    [
      [
        `/api/v1/access-groups/${group.id}`,
        { access: [{ mcpId: 'mcp_files', includeFutureTools: false }], expectedAccess: access },
      ],
      [`/api/v1/access-groups/${group.id}`, { access: [], expectedAccess: access }],
      [
        `/api/v1/users/${user.id}`,
        { accessGroupIds: ['agr_first', group.id], expectedAccessGroupIds: user.accessGroupIds },
      ],
      [`/api/v1/api-keys/${key.id}`, { accessGroupIds: ['agr_first'], expectedAccessGroupIds: key.accessGroupIds }],
    ],
  );
});
