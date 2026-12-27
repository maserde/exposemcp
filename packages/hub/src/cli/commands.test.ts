import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import { appendLogLine } from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';
import { accessGroupCommands } from './access-group-commands.ts';
import { OwnerApi } from './owner-api.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
type TestResponse = Awaited<ReturnType<TestHub['owner']>>;
interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}
interface CommandFixture extends TestHub {
  cli: (command: string, input?: string) => Promise<CliResult>;
}
interface GroupCommandFixture extends CommandFixture {
  run: (command: string) => Promise<string>;
  list: (key?: string) => Promise<TestResponse>;
}

async function setup(t: TestContext): Promise<CommandFixture> {
  const hub = await startTestHub(t);
  await hub.hub.ownerServer.listen({ path: hub.paths.ownerSocket });
  const cli = (command: string, input: string = ''): Promise<CliResult> =>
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

  relay.report([online('files', ['read', 'write', 'erase', 'rename'])]);
  await waitFor(async () => (await cli('tools pending')).stdout.startsWith('files\trename\tnew'));
  const reviewed = JSON.parse((await cli('tools review files --json')).stdout);
  assert.deepEqual(
    reviewed.map(({ name, review }: { name: string; review: string }) => ({ name, review })),
    [{ name: 'rename', review: 'reviewed' }],
  );
  assert.match((await cli('mcps log-inputs files on')).stdout, /Warning/);
});

test('shows when a client waits for an MCP without known tools', async (t) => {
  const { cli, connectRelay, expose, mcp, workos } = await setup(t);
  await connectRelay('home', [{ ...online('ide', []), status: 'offline' }]);
  const { hostname } = await expose('ide');
  await mcp(hostname, await workos.mcpToken(hostname), 'tools/list');
  const list = async (): Promise<string[]> => (await cli('clients list')).stdout.trim().split('\t');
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

test('users allow reports invitations and users invite retries without changing access', async (t) => {
  const { cli, connectRelay, workos } = await setup(t);
  await connectRelay('fixture', [online('files', ['read'])]);
  const success = await cli('users allow sent@example.com --mcp files');
  assert.equal(success.code, 0);
  assert.match(success.stdout, /^Invitation sent\.$/m);
  const json = await cli('users allow json@example.com --mcp files --json');
  assert.equal(json.code, 0);
  assert.deepEqual(JSON.parse(json.stdout).invitation, { status: 'sent', reason: null });

  const refusal = 'An account already exists.';
  workos.state.invitationRefusals.set('failed@example.com', refusal);
  workos.state.invitationRefusals.set('failed-json@example.com', refusal);
  const failed = await cli('users allow failed@example.com --mcp files');
  assert.equal(failed.code, 0);
  assert.match(
    failed.stdout,
    /Invitation not sent: An account already exists\.\nTo try again: hub users invite failed@example\.com/,
  );
  const failedJson = await cli('users allow failed-json@example.com --mcp files --json');
  assert.equal(failedJson.code, 0);
  assert.deepEqual(JSON.parse(failedJson.stdout).invitation, { status: 'failed', reason: refusal });

  const count = workos.state.requests.filter(({ path }) => path.includes('/invitations')).length;
  const changed = await cli('users allow sent@example.com --mcp files');
  const changedJson = await cli('users allow sent@example.com --mcp files --json');
  assert.equal(changed.code, 0);
  assert.equal(changedJson.code, 0);
  assert.doesNotMatch(changed.stdout, /invitation/i);
  assert.equal(Object.hasOwn(JSON.parse(changedJson.stdout), 'invitation'), false);
  assert.equal(workos.state.requests.filter(({ path }) => path.includes('/invitations')).length, count);

  const retryDenied = await cli('users invite failed@example.com --json');
  assert.equal(retryDenied.code, 1);
  assert.match(retryDenied.stderr, /An account already exists\. \(invitation_refused,/);
  workos.state.invitationRefusals.delete('failed@example.com');
  const retry = await cli('users invite failed@example.com');
  assert.equal(retry.code, 0);
  assert.equal(retry.stdout.trim(), 'Invitation sent to failed@example.com.');
  const retryJson = await cli('users invite failed@example.com --json');
  assert.equal(retryJson.code, 0);
  assert.deepEqual(JSON.parse(retryJson.stdout), { status: 'sent', reason: null });
  const unknown = await cli('users invite missing@example.com');
  assert.equal(unknown.code, 1);
  assert.equal(unknown.stderr, (await cli('users show missing@example.com')).stderr);
  assert.match((await cli('help')).stdout, /users invite/);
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
async function setupGroups(t: TestContext): Promise<GroupCommandFixture> {
  const hub = await setup(t);
  await hub.connectRelay('home', [online('files', ['read', 'write']), online('reports', ['view'])]);
  const hostname = 'mcp-files.example.com';
  const run = async (command: string): Promise<string> => {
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
  const list = (key: string = token): Promise<TestResponse> => hub.mcp(hostname, key, 'tools/list');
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
  assert.match(await run('keys list'), /\talpha\t\d{4}-\d{2}-\d{2}T[^\t\n]+Z$/m);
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
    /^All clients of reader@example\.com can use now:\nDirect MCPs: files\.\nAccess groups: direct\.\nClients that already wait must connect again\. Blocked clients stay blocked\.\nInvitation sent\.$/,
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
  for (const [text, width, groupColumn, values] of [
    [userList, 5, 4, ['direct', 'no access group']],
    [keyList, 7, 5, ['direct', 'no access group']],
    [clientList, 9, 7, ['follows the user', '-']],
  ] as const) {
    const rows = text.split('\n').map((line) => line.split('\t'));
    assert.ok(rows.every((row) => row.length === width));
    for (const value of values) {
      assert.ok(rows.some((row) => row[groupColumn] === value));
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

test('client list reports disconnected without changing the saved status', async (t) => {
  const { cli, paths, connectRelay, expose, mcp, workos } = await setup(t);
  await connectRelay('fixture', [online('files', ['read'])]);
  const { hostname } = await expose('files');
  await mcp(hostname, await workos.mcpToken(hostname), 'tools/list');
  const [client] = JSON.parse((await cli('clients list --json')).stdout);
  assert.equal(client.disconnectedAt, null);
  const db = openDatabase(paths.database);
  t.after(() => db.destroy());
  await db
    .updateTable('credentials')
    .set({ disconnected_at: '2026-01-01T00:00:00.000Z' })
    .where('id', '=', client.id)
    .execute();
  assert.match((await cli('clients list')).stdout, /^Claude\tpending \(disconnected\)\t/);
  await db
    .updateTable('credentials')
    .set({ last_used_at: '2026-01-01T00:00:01.000Z' })
    .where('id', '=', client.id)
    .execute();
  assert.doesNotMatch((await cli('clients list')).stdout, /disconnected/);
});

test('activity CLI filters history by name or ID and keeps unsafe characters out of text tables', async (t) => {
  const h = await setup(t);
  await h.connectRelay('demo', [online('files', ['read'])]);
  const mcp = await h.expose('files');
  h.workos.state.apps.push({
    client_id: 'client_sample',
    name: 'DemoClient',
    redirect_uris: [{ uri: 'https://app.example.com/callback' }],
  });
  const token = await h.workos.mcpToken(mcp.hostname, { client_id: 'client_sample' });
  await h.mcp(mcp.hostname, token, 'tools/list');
  const {
    items: [client],
  } = (await h.owner('GET', '/api/v1/clients')).body;
  const cli = async (args: string): Promise<string> => {
    const result = await h.cli(args);
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  await cli(`clients approve ${client.id}`);
  const { key, id } = JSON.parse(await cli('keys create sample --days 1 --mcp files --json'));
  await cli('keys create unused --days 1 --mcp files --json');
  assert.equal((await h.mcp(mcp.hostname, key, 'tools/call', { name: 'read' })).status, 200);
  const bad = 'no\nrow\t\u001b[31mred\u001b[0m';
  await h.mcp(mcp.hostname, token, 'tools/call', { name: bad });
  const activity = await cli('activity list');
  const clients = await cli('clients list');
  const keys = await cli('keys list');
  assert.match(activity, /\tno row red\tdenied \(tool_not_found\)\t\d+ ms\t/);
  assert.ok(activity.split('\n').every((line) => line.split('\t').length === 8));
  assert.equal(activity.includes('\u001b'), false);
  assert.match(clients, /\t20\d\d-.*Z$/m);
  assert.match(keys, /^unused\t.*\tnever used$/m);
  assert.match(keys, /^sample\t.*\t20\d\d-.*Z$/m);
  const combined = JSON.parse(
    await cli(
      'activity list --user OWNER@example.com --client DemoClient --mcp files --result denied --since 2h --until 2090-01-01T00:00:00Z --limit 1 --json',
    ),
  );
  assert.equal(combined.length, 1);
  assert.equal(combined[0].tool, bad);
  assert.equal(combined[0].credentialId, client.id);
  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
  assert.equal(
    JSON.parse(await cli(`activity list --key sample --since ${today} --until ${tomorrow} --json`))[0].credentialId,
    id,
  );
  assert.deepEqual(JSON.parse(await cli(`activity list --until ${today} --json`)), []);
  assert.equal((await h.owner('DELETE', `/api/v1/clients/${client.id}`)).status, 204);
  await cli('keys remove sample');
  assert.equal(JSON.parse(await cli(`activity list --client ${client.id} --mcp ${mcp.id} --json`)).length, 1);
  assert.equal(JSON.parse(await cli(`activity list --key ${id} --json`)).length, 1);
  assert.deepEqual(JSON.parse(await cli('activity list --mcp mcp_deleted --json')), []);
  const db = new Sqlite(h.paths.activity);
  try {
    db.exec(
      'INSERT INTO activity (time,userEmail,credentialId,credentialName,credentialType,mcpId,mcp,tool,result,code,durationMs,requestId) ' +
        'SELECT time,userEmail,credentialId,credentialName,credentialType,mcpId,mcp,tool,result,code,durationMs,requestId FROM activity CROSS JOIN (WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<60) SELECT i FROM n)',
    );
  } finally {
    db.close();
  }
  assert.equal(JSON.parse(await cli('activity list --json')).length, 50);
  const pages = JSON.parse(await cli('activity list --limit 101 --json'));
  assert.equal(pages.length, 101);
  assert.equal(new Set(pages.map(({ id }: { id: string }) => id)).size, 101);
  for (const [args, error] of [
    ['--client DemoClient --key sample', /not both/],
    ['--client missing', /client/i],
    ['--key missing', /API key/i],
    ['--mcp missing', /MCP/],
    ['--mcp files --mcp other', /at most one/],
    ['--result missing', /must be success/],
    ['--since 1w', /--since/],
    ['--until 2026-02-30', /--until/],
    ['--user invalid', /userEmail/],
    ['--limit 0', /whole number/],
    ['--limit 1.5', /whole number/],
    ['--limit 1001', /whole number/],
  ] as const) {
    const result = await h.cli(`activity list ${args}`);
    assert.equal(result.code, 1);
    assert.match(result.stderr, error);
  }
  t.diagnostic(`activity list\n${activity}`);
  t.diagnostic(`clients list\n${clients}`);
  // The samples only need status and last use; don't print even a test key hint.
  t.diagnostic(`keys list (key hints omitted)\n${keys.replace(/••••\S+/g, '[masked]')}`);
});

test('client messages and the replacedAccess warning cannot inject terminal controls', async (t) => {
  const { run, list, workos } = await setupGroups(t);
  const name = 'Demo\nClient\t\u001b[31mred\u001b[0m';
  workos.state.apps[0]!.name = name;
  const reader = workos.state.users.find(({ id }) => id === 'user_reader');
  assert.ok(reader);
  Object.assign(reader, { first_name: name, last_name: null });
  assert.equal((await list()).body.code, 'client_not_approved');
  const [pending] = JSON.parse(await run('clients list --json'));
  assert.equal(pending.name, name);
  for (const [command, expected] of [
    [`clients approve ${pending.id} --mcp files`, 'Approved "Demo Client red" for Reader@example.com.'],
    [`clients access ${pending.id} --mcp files`, 'Changed the access of "Demo Client red".'],
    [`clients revoke ${pending.id}`, '"Demo Client red" is blocked now.'],
    [`clients approve ${pending.id} --mcp files`, 'Approved "Demo Client red" for Reader@example.com.'],
  ] as const) {
    assert.equal(await run(command), expected);
  }
  const allowed = await run('users allow reader@example.com --mcp files --tool read');
  assert.equal(allowed.split('\n').at(-1), 'Warning: client "Demo Client red" lost tools on MCP "files": write.');
  assert.equal(allowed.split('\n').length, 6);
  assert.equal((await list()).status, 200);
  assert.match(await run('users show reader@example.com'), /^Name: Demo Client red$/m);
  assert.equal(JSON.parse(await run('users show reader@example.com --json')).user.name, name);
  assert.equal(await run(`clients remove ${pending.id}`), 'Removed "Demo Client red".');
});

test('hub logs cleans every terminal field but leaves JSON intact', async (t) => {
  const h = await setup(t);
  await h.connectRelay('home', [online('files', ['read'])]);
  const { hostname, id } = await h.expose('files');
  const {
    body: { key },
  } = await h.owner('POST', '/api/v1/api-keys', {
    body: {
      name: 'sample',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      access: [{ mcpId: id }],
    },
  });
  const tool = 'no\nrow\t\u001b[31mred\u001b[0m';
  const call = await h.mcp(hostname, key, 'tools/call', { name: tool });
  const requestId = String(call.headers['x-request-id']);
  const time = new Date().toISOString();
  appendLogLine(
    h.paths.logs,
    'app',
    time,
    JSON.stringify({
      time,
      requestId,
      level: 'info\t',
      service: 'demo\rservice',
      event: '\u001b[31mfixture\u001b[0m',
      message: 'one\nline',
      'extra\tkey': 'extra\nvalue',
    }),
  );
  const text = await h.cli(`logs --request ${requestId}`);
  assert.equal(text.code, 0, text.stderr);
  assert.ok(text.stdout.split('\n').some((line) => line.includes('tool=no row red')));
  assert.ok(
    text.stdout
      .split('\n')
      .some((line) => line.includes('info   demo service  fixture  one line  extra key=extra value')),
  );
  for (const control of ['\u001b', '\t', '\r']) {
    assert.equal(text.stdout.includes(control), false);
  }
  const json = await h.cli(`logs --request ${requestId} --json`);
  assert.equal(json.code, 0, json.stderr);
  const rows = JSON.parse(json.stdout);
  assert.ok(rows.some((entry: { tool?: string }) => entry.tool === tool));
  assert.ok(rows.some((entry: { message?: string }) => entry.message === 'one\nline'));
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
