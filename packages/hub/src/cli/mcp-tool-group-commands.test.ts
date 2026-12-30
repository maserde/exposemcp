import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { seedLegacyClient } from '@exposemcp/hub/testing/oauth-browser.ts';
import { startGroupCliHub } from '@exposemcp/hub/testing/start-cli-hub.ts';
import { mcpToolGroupCommands } from './mcp-tool-group-commands.ts';
import { OwnerApi } from './owner-api.ts';

// "access group" is the old name of "MCP tool group" (BE-90).
test('legacy CLI aliases preserve output and combine old and new option values', async (t) => {
  const { cli, run } = await startGroupCliHub(t);
  const first = JSON.parse(await run('access-groups create alias-first --json'));
  const second = JSON.parse(await run('mcp-tool-groups create alias-second --json'));
  assert.equal(await run('access-groups list --json'), await run('mcp-tool-groups list --json'));
  const result = await cli(
    'users allow reader@example.com --access-group alias-first --mcp-tool-group=alias-second --json',
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout).mcpToolGroupIds.sort(), [first.id, second.id].sort());
  const [legacy, canonical] = await Promise.all([
    cli('access-groups show missing'),
    cli('mcp-tool-groups show missing'),
  ]);
  assert.deepEqual(legacy, canonical);
  assert.equal(legacy.code, 1);
  const help = await run('help');
  assert.match(help, /^ {2}mcp-tool-groups\s+Manage MCP tool groups/m);
  assert.doesNotMatch(help, /^ {2}access-groups\b/m);
  assert.match(help, /^The old names access-groups and --access-group mean mcp-tool-groups and --mcp-tool-group\.$/m);
});

test('manages an MCP tool group from the CLI and enforces it on the next client request', async (t) => {
  const { run, list } = await startGroupCliHub(t);
  await run('mcp-tool-groups create readers');
  await run('mcp-tool-groups allow readers --mcp files --tool read');
  await run('mcp-tool-groups create enrollment');
  await run('users allow reader@example.com --mcp-tool-group enrollment');
  await run('mcp-tool-groups assign readers --user Reader@example.com');
  const before = await run('users show reader@example.com');
  assert.match(before, /^files\tread\tgroup readers$/m);
  const ready = await list();
  assert.equal(ready.status, 200);
  assert.deepEqual(
    ready.body.result.tools.map(({ name }: { name: string }) => name),
    ['read'],
  );
  const listing = await run('mcp-tool-groups list');
  assert.match(listing, /^readers\tfiles\t1 user\t0 API keys\t0 clients\t-\tagr_/m);
  const group = await run('mcp-tool-groups show readers');
  assert.match(group, /^files\tfiles\tread\tfuture tools: no$/m);
  assert.match(group, /^Users: reader@example\.com$/m);
  const user = await run('users show reader@example.com');
  assert.match(user, /^Name: Test Reader$/m);
  assert.match(user, /^Claude\tactive\tcrd_/m);
  assert.match(user, /^files\tread\tgroup readers$/m);
  const json = JSON.parse(await run('users show reader@example.com --json'));
  assert.deepEqual(json.tools[0].sources, [
    {
      type: 'mcp_tool_group',
      mcpToolGroupId: json.mcpToolGroups.find(({ name }: { name: string }) => name === 'readers').id,
    },
  ]);
  await run('mcp-tool-groups disallow readers --mcp files');
  assert.equal((await list()).body.code, 'access_denied');
  const removed = await run('mcp-tool-groups remove readers');
  assert.match(removed, /^Users: reader@example\.com$/m);
  assert.match(await run('users list'), /enrollment/);
  for (const [command, output] of [
    ['mcp-tool-groups list', listing],
    ['mcp-tool-groups show', group],
    ['users show', user],
    ['mcp-tool-groups remove', removed],
  ]) {
    t.diagnostic(`${command}\n${output}`);
  }
});

test('group changes preserve other MCPs and assignments, including group-only API keys', async (t) => {
  const { run, list } = await startGroupCliHub(t);
  const a = JSON.parse(await run('mcp-tool-groups create alpha --json'));
  const b = JSON.parse(await run('mcp-tool-groups create beta --json'));
  await run('mcp-tool-groups allow alpha --mcp files --mcp reports');
  await run('mcp-tool-groups allow alpha --mcp files --tool read --future-tools');
  const group = await run('mcp-tool-groups show alpha');
  assert.match(group, /^files\tfiles\tread\tfuture tools: yes$/m);
  assert.match(group, /^reports\treports\tview\tfuture tools: no$/m);
  await run('users allow reader@example.com --mcp-tool-group beta');
  await run('mcp-tool-groups assign alpha --user reader@example.com');
  const repeated = JSON.parse(await run('mcp-tool-groups assign alpha --user reader@example.com --json'));
  assert.deepEqual(repeated.mcpToolGroupIds.sort(), [a.id, b.id].sort());
  const user = JSON.parse(await run('mcp-tool-groups unassign alpha --user reader@example.com --json'));
  assert.deepEqual(user.mcpToolGroupIds, [b.id]);
  const key = JSON.parse(await run('keys create script --days 2 --mcp-tool-group alpha --json'));
  assert.deepEqual(key.access, []);
  assert.deepEqual(key.mcpToolGroupIds, [a.id]);
  assert.equal((await list(key.key)).status, 200);
  assert.match(await run('keys list'), /\talpha\t\d{4}-\d{2}-\d{2}T[^\t\n]+Z$/m);
  const withBoth = JSON.parse(await run('mcp-tool-groups assign beta --key script --json'));
  assert.deepEqual(withBoth.mcpToolGroupIds.sort(), [a.id, b.id].sort());
  const withOne = JSON.parse(await run('mcp-tool-groups unassign beta --key script --json'));
  assert.deepEqual(withOne.mcpToolGroupIds, [a.id]);
  assert.match(await run('mcp-tool-groups show alpha'), /API keys: script/);
});

test('users allow adds groups without replacing direct access and replaces direct access without removing groups', async (t) => {
  const { run } = await startGroupCliHub(t);
  const a = JSON.parse(await run('mcp-tool-groups create alpha --json'));
  const b = JSON.parse(await run('mcp-tool-groups create beta --json'));
  const direct = JSON.parse(
    await run('users allow reader@example.com --mcp files --tool read --future-tools --mcp-tool-group alpha --json'),
  );
  const updated = JSON.parse(await run('users allow reader@example.com --mcp-tool-group beta --json'));
  assert.deepEqual(updated.access, direct.access);
  assert.deepEqual(updated.mcpToolGroupIds.sort(), [a.id, b.id].sort());
  assert.match(await run('users show reader@example.com'), /Future tools \(MCP, source\):\nfiles\tdirect/);
  const replaced = JSON.parse(await run('users allow reader@example.com --mcp reports --json'));
  assert.deepEqual(replaced.mcpToolGroupIds.sort(), [a.id, b.id].sort());
  assert.equal(replaced.access.length, 1);
  assert.notEqual(replaced.mcpIds[0], direct.mcpIds[0]);
});

test('warns by name about replaced access and only changes status and rememberApp for listed clients', async (t) => {
  const hub = await startGroupCliHub(t);
  const { cli, run, list } = hub;
  const files = JSON.parse(await run('mcps list --json')).find((entry: { name: string }) => entry.name === 'files');
  await seedLegacyClient(hub, 'user_reader', 'Reader@example.com', 'Claude', files.id);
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

test('lists the new commands and rejects invalid MCP tool group options', async (t) => {
  const { cli, run } = await startGroupCliHub(t);
  await run('mcp-tool-groups create readers');
  const help = await run('mcp-tool-groups --help');
  for (const command of ['list', 'show', 'create', 'allow', 'disallow', 'assign', 'unassign', 'remove']) {
    assert.match(help, new RegExp(`^  ${command}\\b`, 'm'));
  }
  assert.match(await run('users --help'), /^ {2}show \[options] <email>/m);
  const allowHelp = await run('users allow --help');
  assert.match(allowHelp, /--mcp replaces all direct access and keeps the groups/);
  assert.match(allowHelp, /--mcp-tool-group adds groups and keeps direct access/);
  for (const [command, error] of [
    ['mcp-tool-groups allow readers', /at least one MCP/],
    ['mcp-tool-groups allow readers --mcp files --mcp reports --tool read', /--tool works only with one --mcp/],
    ['mcp-tool-groups allow readers --mcp files --tool missing', /no tool named "missing"/],
    ['mcp-tool-groups disallow readers', /at least one MCP/],
    ['mcp-tool-groups disallow readers --mcp files --tool read', /unknown option '--tool'/],
    ['mcp-tool-groups disallow readers --mcp files --future-tools', /unknown option '--future-tools'/],
    ['mcp-tool-groups list --mcp-tool-group readers', /unknown option '--mcp-tool-group'/],
    ['mcp-tool-groups show readers --user reader@example.com', /unknown option '--user'/],
    ['mcp-tool-groups disallow readers --mcp files', /not in the MCP tool group/],
    ['mcp-tool-groups assign readers', /exactly one/],
    ['mcp-tool-groups assign readers --user reader@example.com --key script', /exactly one/],
    ['mcp-tool-groups unassign readers', /exactly one/],
    ['mcp-tool-groups unassign readers --user reader@example.com --key script', /exactly one/],
    ['users allow reader@example.com --mcp-tool-group readers --tool read', /--tool needs --mcp/],
    ['users allow reader@example.com --mcp-tool-group readers --future-tools', /--future-tools needs --mcp/],
    ['users allow reader@example.com --mcp files --mcp reports --tool read', /--tool works only with one --mcp/],
    ['users allow reader@example.com --mcp-tool-group missing', /no MCP tool group named "missing"/],
    ['keys create script --days 2 --mcp-tool-group readers --tool read', /--tool needs --mcp/],
    ['keys create script --days 2 --mcp-tool-group readers --future-tools', /--future-tools needs --mcp/],
  ] as const) {
    const { code, stderr } = await cli(command);
    assert.equal(code, 1, command);
    assert.match(stderr, error, command);
  }
});

test('MCP tool group commands send the snapshot they read and do not retry conflicts', async (t) => {
  const api = new OwnerApi('unused');
  const access = [{ mcpId: 'mcp_files', toolIds: ['tool_read'], includeFutureTools: false }];
  const group = {
    id: 'agr_editing',
    name: 'editing',
    access,
    userCount: 0,
    apiKeyCount: 0,
    clientCount: 0,
    link: { enabled: false, hostname: null, url: null },
  };
  const user = { id: 'usr_editing', email: 'reader@example.com', mcpToolGroupIds: ['agr_first'] };
  const key = { id: 'crd_editing', name: 'script', mcpToolGroupIds: ['agr_first', group.id] };
  const lists: Record<string, object[]> = {
    '/api/v1/mcp-tool-groups': [group],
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
      mcpToolGroupCommands[`mcp-tool-groups ${action}`]!.run({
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
        `/api/v1/mcp-tool-groups/${group.id}`,
        { access: [{ mcpId: 'mcp_files', includeFutureTools: false }], expectedAccess: access },
      ],
      [`/api/v1/mcp-tool-groups/${group.id}`, { access: [], expectedAccess: access }],
      [
        `/api/v1/users/${user.id}`,
        { mcpToolGroupIds: ['agr_first', group.id], expectedMcpToolGroupIds: user.mcpToolGroupIds },
      ],
      [`/api/v1/api-keys/${key.id}`, { mcpToolGroupIds: ['agr_first'], expectedMcpToolGroupIds: key.mcpToolGroupIds }],
    ],
  );
});
