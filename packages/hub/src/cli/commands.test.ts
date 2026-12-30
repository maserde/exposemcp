import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Browser, seedLegacyClient } from '@exposemcp/hub/testing/oauth-browser.ts';
import { startCliHub } from '@exposemcp/hub/testing/start-cli-hub.ts';
import { online, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';

test('exposes an MCP, and gives a script and a client access to it', async (t) => {
  const { cli, connectRelay, mcp, tokens, logIn } = await startCliHub(t);
  await logIn();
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

  const token = await tokens.issue(hostname);
  await mcp(hostname, token, 'tools/list');

  const [name, status, wanted, user, , address, id] = (await cli('clients list')).stdout.trim().split('\t');

  assert.deepEqual(
    [name, status, wanted, user, address],
    ['Claude', 'active', 'files', 'Owner@example.com', 'https://claude.ai/callback'],
  );
  assert.equal((await cli(`clients revoke ${id}`)).code, 0);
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

test('an empty MCP creates no waiting client and explicit future tools still allow unblocking', async (t) => {
  const hub = await startCliHub(t);
  const { cli, connectRelay, expose } = hub;
  await hub.logIn();
  await connectRelay('home', [{ ...online('ide', []), status: 'offline' }]);
  const ide = await expose('ide');
  const browser = new Browser(hub);
  browser.resource = `https://${ide.hostname}/mcp`;
  await browser.register();

  assert.equal((await browser.decide(await browser.login())).status, 403);
  assert.deepEqual(JSON.parse((await cli('clients list --json')).stdout), []);

  await seedLegacyClient(hub, 'user_owner', 'owner@example.com', 'Claude', ide.id);
  const list = async (): Promise<string[]> => (await cli('clients list')).stdout.trim().split('\t');
  const id = (await list())[6];

  assert.match((await cli(`clients approve ${id} --mcp ide`)).stderr, /"ide" has no known tools yet/);
  assert.equal((await cli(`clients approve ${id} --mcp ide --future-tools`)).code, 0);
  assert.deepEqual((await list()).slice(1, 3), ['active', 'ide']);
});

test('turns auto-approval on and off, and shows its state', async (t) => {
  const { cli, connectRelay, expose, logIn, mcp, tokens } = await startCliHub(t);
  await connectRelay('home', [online('files', ['read'])]);
  const { hostname } = await expose('files');

  assert.match((await cli('clients auto-approve')).stdout, /is off/);
  assert.match((await cli('clients auto-approve on')).stderr, /must log in to the Hub once/);

  await logIn();
  assert.match((await cli('clients auto-approve on')).stdout, /on for every exposed MCP/);
  assert.match((await cli('clients auto-approve on --mcp files')).stdout, /is on for files\./);
  assert.equal((await mcp(hostname, await tokens.issue(hostname), 'tools/list')).status, 200);

  assert.match((await cli('clients list')).stdout, /^Claude\tactive\tfiles\tOwner@example\.com/);
  assert.match((await cli('clients auto-approve')).stdout, /is on for files\./);
  assert.match((await cli('clients auto-approve off --mcp files')).stderr, /only with "on"/);
  assert.match((await cli('clients auto-approve maybe')).stderr, /"on" or "off"/);
  assert.match((await cli('clients auto-approve off')).stdout, /is off/);
});

test('users allow reports invitations and users invite retries without changing access', async (t) => {
  const { cli, connectRelay, workos } = await startCliHub(t);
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
  assert.match((await cli('users --help')).stdout, /^ {2}invite \[options] <email>/m);
});

test('lets the clients of a user on the list in, and blocks them after the removal', async (t) => {
  const { cli, connectRelay, expose, mcp, workos, tokens } = await startCliHub(t);
  await connectRelay('home', [online('files', ['read'])]);
  const { hostname } = await expose('files');

  workos.state.users.push({ id: 'user_other', email: 'Other@example.com', email_verified: true });

  assert.match((await cli('users list')).stdout, /no users on the list/);
  assert.match((await cli('users allow other@example.com')).stderr, /at least one MCP/);
  assert.match(
    (await cli('users allow Other@example.com --mcp files')).stdout,
    /All clients of other@example\.com can use now:\nDirect MCPs: files\./,
  );
  assert.match((await cli('users allow other@example.com --mcp files')).stdout, /files\./, 'twice is fine');
  assert.match((await cli('users list')).stdout, /^other@example\.com\tfiles\t/);
  const token = await tokens.issue(hostname, { sub: 'user_other' });
  assert.equal((await mcp(hostname, token, 'tools/list')).status, 200);
  assert.match((await cli('users remove Other@example.com')).stdout, /clients are blocked/);
  assert.equal((await mcp(hostname, token, 'tools/list')).body.code, 'access_denied');
  assert.match((await cli('users remove other@example.com')).stderr, /no user named/);
});

test('explains wrong input, and never takes a secret as an argument', async (t) => {
  const { cli } = await startCliHub(t);
  for (const [command, message] of [
    ['mcps expose nothing', /There is no MCP named "nothing"/],
    ['keys create ci --mcp x', /--days 90/],
    ['keys create ci --days 5', /at least one MCP/],
    [
      'setup --url http://hub.example.com --email a@b.co --client-id client_1 --authkit-url https://a.authkit.app',
      /https/,
    ],
    ['integrations set workos --api-key sk_1', /unknown option '--api-key'/],
    ['integrations set loki --url https://loki.example.com --tenant', /tenant/],
  ] as const) {
    const { code, stderr } = await cli(command, 'sk_test\n');
    assert.equal(code, 1, command);
    assert.match(stderr, message, command);
  }
  const { stdout, stderr, code } = await cli('nonsense');
  assert.equal(code, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /unknown command 'nonsense'/);
});
