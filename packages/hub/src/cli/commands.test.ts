import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { type TestContext, test } from 'node:test';
import { online, startTestHub, waitFor } from '../testing/start-test-hub.ts';

async function setup(t: TestContext) {
  const hub = await startTestHub(t);
  await hub.hub.ownerServer.listen({ path: hub.paths.ownerSocket });
  const cli = (command: string, input = '') =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        [new URL('./main.ts', import.meta.url).pathname, ...command.split(' ')],
        { env: { ...process.env, DATA_DIR: dirname(hub.paths.database) } },
        (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }),
      );
      child.stdin!.end(input);
    });
  return { ...hub, cli };
}

test('exposes an MCP, and gives a script and a client access to it', async (t) => {
  const { cli, connectRelay, mcp, workos } = await setup(t);
  const relay = await connectRelay('home', [online('files', ['read', 'write'])]);
  const hostname = 'mcp-files.example.com';
  assert.match((await cli('mcps list')).stdout, /^files\tonline\thidden/);
  assert.match(
    (await cli(`mcps expose files --hostname ${hostname}`)).stdout,
    /https:\/\/mcp-files\.example\.com\/mcp/,
  );

  const created = await cli('keys create ci --days 30 --mcp files --tool read --json');
  const { key } = JSON.parse(created.stdout);
  assert.deepEqual(
    (await mcp(hostname, key, 'tools/list')).body.result.tools.map(({ name }: { name: string }) => name),
    ['read'],
  );
  await cli('keys access ci --mcp files');
  assert.equal((await mcp(hostname, key, 'tools/list')).body.result.tools.length, 2);
  await cli('keys revoke ci');
  assert.equal((await mcp(hostname, key, 'tools/list')).status, 401);

  const token = await workos.mcpToken(hostname);
  await mcp(hostname, token, 'tools/list');
  const [name, status, wanted, user, , address, id] = (await cli('clients list')).stdout.trim().split('\t');
  assert.deepEqual(
    [name, status, wanted, user, address],
    ['Claude', 'pending', 'files', 'Owner@example.com', 'https://claude.ai/callback'],
  );
  assert.match((await cli(`clients approve ${id} --remember-app`)).stdout, /Approved "Claude"/);
  assert.equal(JSON.parse((await cli('clients list --json')).stdout)[0].rememberApp, true);
  assert.equal((await mcp(hostname, token, 'tools/list')).status, 200);

  relay.report([online('files', ['read', 'write', 'erase'])]);
  await waitFor(async () => (await cli('tools pending')).stdout.startsWith('files\terase\tnew'));
  assert.match((await cli('tools review files')).stdout, /Marked 1 tools/);
  assert.match((await cli('mcps log-inputs files on')).stdout, /Warning/);
});

test('shows when a client waits for an MCP without known tools', async (t) => {
  const { cli, connectRelay, expose, mcp, workos } = await setup(t);
  await connectRelay('home', [{ ...online('ide', []), status: 'offline' }]);
  const { hostname } = await expose('ide');
  await mcp(hostname, await workos.mcpToken(hostname), 'tools/list');
  const list = async () => (await cli('clients list')).stdout.trim().split('\t');
  const id = (await list())[6];
  assert.deepEqual((await list()).slice(1, 3), ['pending', 'ide (no tools)']);
  assert.match((await cli(`clients approve ${id}`)).stderr, /"ide" has no known tools yet/);
  assert.equal((await cli(`clients approve ${id} --future-tools`)).code, 0);
  assert.deepEqual((await list()).slice(1, 3), ['active', 'ide']);
});

test('turns auto-approval on and off, and shows its state', async (t) => {
  const { cli, connectRelay, expose, logIn, mcp, workos } = await setup(t);
  await connectRelay('home', [online('files', ['read'])]);
  const { hostname } = await expose('files');
  assert.match((await cli('clients auto-approve')).stdout, /is off/);
  assert.match((await cli('clients auto-approve on')).stderr, /must log in to the Hub once/);
  await logIn();
  assert.match((await cli('clients auto-approve on')).stdout, /on for every exposed MCP/);
  assert.match((await cli('clients auto-approve on --mcp files')).stdout, /is on for files\./);
  assert.equal((await mcp(hostname, await workos.mcpToken(hostname), 'tools/list')).status, 200);
  assert.match((await cli('clients list')).stdout, /^Claude\tactive\tfiles\tOwner@example\.com/);
  assert.match((await cli('clients auto-approve')).stdout, /is on for files\./);
  assert.match((await cli('clients auto-approve off --mcp files')).stderr, /only with "on"/);
  assert.match((await cli('clients auto-approve maybe')).stderr, /"on" or "off"/);
  assert.match((await cli('clients auto-approve off')).stdout, /is off/);
});

test('lets the clients of a user on the list in, and blocks them after the removal', async (t) => {
  const { cli, connectRelay, expose, mcp, workos } = await setup(t);
  await connectRelay('home', [online('files', ['read'])]);
  const { hostname } = await expose('files');
  workos.state.users.push({ id: 'user_other', email: 'Other@example.com', email_verified: true });
  const token = await workos.mcpToken(hostname, { sub: 'user_other' });
  assert.match((await cli('users list')).stdout, /no users on the list/);
  assert.match((await cli('users allow other@example.com')).stderr, /at least one MCP/);
  assert.match(
    (await cli('users allow Other@example.com --mcp files')).stdout,
    /All clients of other@example\.com can use now:\nDirect MCPs: files\./,
  );
  assert.match((await cli('users allow other@example.com --mcp files')).stdout, /files\./, 'twice is fine');
  assert.match((await cli('users list')).stdout, /^other@example\.com\tfiles\t/);
  assert.equal((await mcp(hostname, token, 'tools/list')).status, 200);
  assert.match((await cli('users remove Other@example.com')).stdout, /clients are blocked/);
  assert.equal((await mcp(hostname, token, 'tools/list')).body.code, 'access_denied');
  assert.match((await cli('users remove other@example.com')).stderr, /no user named/);
});

test('explains wrong input, and never takes a secret as an argument', async (t) => {
  const { cli } = await setup(t);
  for (const [command, message] of [
    ['mcps expose nothing', /There is no MCP named "nothing"/],
    ['keys create ci --mcp x', /--days 90/],
    ['keys create ci --days 5', /at least one MCP/],
    [
      'setup --url http://hub.example.com --email a@b.co --client-id client_1 --authkit-url https://a.authkit.app',
      /https/,
    ],
    ['integrations set workos --api-key sk_1', /Unknown option '--api-key'/],
    ['integrations set loki --url https://loki.example.com --tenant', /tenant/],
  ] as const) {
    const { code, stderr } = await cli(command, 'sk_test\n');
    assert.equal(code, 1, command);
    assert.match(stderr, message, command);
  }
  const { stdout, code } = await cli('nonsense');
  assert.equal(code, 1);
  assert.match(stdout, /hub clients approve/);
});

/** Keeps setup on the fake Hub while exercising every access change through the executable. */
async function setupGroups(t: TestContext) {
  const hub = await setup(t);
  await hub.connectRelay('home', [online('files', ['read', 'write']), online('reports', ['view'])]);
  const hostname = 'mcp-files.example.com';
  const run = async (command: string) => {
    const { code, stdout, stderr } = await hub.cli(command);
    assert.equal(code, 0, `${command}: ${stderr}`);
    return stdout.trim();
  };
  await run(`mcps expose files --hostname ${hostname}`);
  const reader = {
    id: 'user_reader',
    email: 'Reader@example.com',
    email_verified: true,
    first_name: 'Test',
    last_name: 'Reader',
  };
  hub.workos.state.users.push(reader);
  const token = await hub.workos.mcpToken(hostname, { sub: 'user_reader' });
  const list = (key = token) => hub.mcp(hostname, key, 'tools/list');
  return { ...hub, run, list };
}

test('manages an access group from the CLI and enforces it on the next client request', async (t) => {
  const { run, list } = await setupGroups(t);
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
  const { run, list } = await setupGroups(t);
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
  assert.match(await run('keys list'), /\talpha$/m);
  const withBoth = JSON.parse(await run('access-groups assign beta --key script --json'));
  assert.deepEqual(withBoth.accessGroupIds.sort(), [a.id, b.id].sort());
  const withOne = JSON.parse(await run('access-groups unassign beta --key script --json'));
  assert.deepEqual(withOne.accessGroupIds, [a.id]);
  assert.match(await run('access-groups show alpha'), /API keys: script/);
});

test('users allow adds groups without replacing direct access and replaces direct access without removing groups', async (t) => {
  const { run } = await setupGroups(t);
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
  const { cli, run, list } = await setupGroups(t);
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
  const { cli, run } = await setupGroups(t);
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

test('labels grant sources, counts, and optional list columns consistently', async (t) => {
  const { run, list, mcp, workos } = await setupGroups(t);
  await run('access-groups create direct');
  await run('access-groups allow direct --mcp reports --future-tools');
  const allowed = await run('users allow reader@example.com --mcp files --future-tools --access-group direct');
  assert.match(
    allowed,
    /^All clients of reader@example\.com can use now:\nDirect MCPs: files\.\nAccess groups: direct\.\nClients that already wait must connect again\. Blocked clients stay blocked\.$/,
  );
  await run('users allow second@example.com --access-group direct');
  await run('users allow third@example.com --mcp files');
  await run('keys create grouped --days 1 --access-group direct --json');
  await run('keys create standalone --days 1 --mcp files --json');
  assert.equal((await list()).status, 200);
  const hostname = 'mcp-files.example.com';
  assert.equal((await mcp(hostname, await workos.mcpToken(hostname), 'tools/list')).body.code, 'client_not_approved');
  const groupList = await run('access-groups list');
  assert.match(groupList, /^direct\treports\t2 users\t1 API key\tagr_/m);
  const shown = await run('users show reader@example.com');
  assert.match(shown, /^files\tread\tdirect$/m);
  assert.match(shown, /^reports\tview\tgroup direct$/m);
  assert.match(shown, /Future tools \(MCP, source\):\nfiles\tdirect\nreports\tgroup direct/);
  const userList = await run('users list');
  const keyList = await run('keys list');
  const clientList = await run('clients list');
  for (const [text, width, values] of [
    [userList, 5, ['direct', 'no access group']],
    [keyList, 6, ['direct', 'no access group']],
    [clientList, 8, ['follows the user', '-']],
  ] as const) {
    const rows = text.split('\n').map((line) => line.split('\t'));
    assert.ok(rows.every((row) => row.length === width));
    for (const value of values) {
      assert.ok(rows.some((row) => row.at(-1) === value));
    }
  }
  const help = await run('help');
  const keyHelp = help.split('\n').findIndex((line) => line.startsWith('  hub keys access '));
  assert.equal(
    help.split('\n')[keyHelp + 1]?.trim(),
    'Replace direct access for this API key and keep its access groups',
  );
  assert.match(help, /Delete the access group and show who loses this access/);
  const removed = await run('access-groups remove direct');
  assert.match(removed, /These users and API keys lose the access that came from this group:/);
  for (const [command, text] of [
    ['access-groups list', groupList],
    ['users show', shown],
    ['users allow', allowed],
    ['access-groups remove', removed],
    [
      'keys access help',
      help
        .split('\n')
        .slice(keyHelp, keyHelp + 2)
        .join('\n'),
    ],
    ['users list', userList],
    ['keys list', keyList],
    ['clients list', clientList],
  ]) {
    t.diagnostic(`${command}\n${text}`);
  }
});
