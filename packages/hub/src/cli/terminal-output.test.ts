import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { seedLegacyClient } from '@exposemcp/hub/testing/oauth-browser.ts';
import { startCliHub, startGroupCliHub } from '@exposemcp/hub/testing/start-cli-hub.ts';
import { online } from '@exposemcp/hub/testing/start-test-hub.ts';
import { appendLogLine } from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';

test('labels grant sources, counts, and optional list columns consistently', async (t) => {
  const { run, list, mcp, tokens, logIn } = await startGroupCliHub(t);
  await logIn();
  await run('mcp-tool-groups create direct');
  await run('mcp-tool-groups allow direct --mcp reports --future-tools');

  const allowed = await run('users allow reader@example.com --mcp files --future-tools --mcp-tool-group direct');
  assert.match(
    allowed,
    /^All clients of reader@example\.com can use now:\nDirect MCPs: files\.\nMCP tool groups: direct\.\nClients that already wait must connect again\. Blocked clients stay blocked\.\nInvitation sent\.$/,
  );
  await run('users allow second@example.com --mcp-tool-group direct');
  await run('users allow third@example.com --mcp files');
  await run('keys create grouped --days 1 --mcp-tool-group direct --json');
  await run('keys create standalone --days 1 --mcp files --json');

  assert.equal((await list()).status, 200);
  const hostname = 'mcp-files.example.com';
  assert.equal((await mcp(hostname, await tokens.issue(hostname), 'tools/list')).status, 200);

  const groupList = await run('mcp-tool-groups list');
  assert.match(groupList, /^direct\treports\t2 users\t1 API key\tagr_/m);

  const shown = await run('users show reader@example.com');
  assert.match(shown, /^files\tread\tdirect$/m);
  assert.match(shown, /^reports\tview\tgroup direct$/m);
  assert.match(shown, /Future tools \(MCP, source\):\nfiles\tdirect\nreports\tgroup direct/);
  const userList = await run('users list');
  const keyList = await run('keys list');
  const clientList = await run('clients list');
  for (const [text, width, groupColumn, values] of [
    [userList, 6, 4, ['direct', 'no MCP tool group']],
    [keyList, 7, 5, ['direct', 'no MCP tool group']],
    [clientList, 9, 7, ['follows the user', '-']],
  ] as const) {
    const rows = text.split('\n').map((line) => line.split('\t'));
    assert.ok(rows.every((row) => row.length === width));
    for (const value of values) {
      assert.ok(rows.some((row) => row[groupColumn] === value));
    }
  }
  const keyHelp = await run('keys access --help');
  assert.match(keyHelp, /^Replace direct access for this API key and keep its MCP tool groups$/m);
  assert.match(await run('mcp-tool-groups remove --help'), /Delete the MCP tool group and show who loses this access/);
  const removed = await run('mcp-tool-groups remove direct');
  assert.match(removed, /These users and API keys lose the access that came from this group:/);
  for (const [command, text] of [
    ['mcp-tool-groups list', groupList],
    ['users show', shown],
    ['users allow', allowed],
    ['mcp-tool-groups remove', removed],
    ['keys access help', keyHelp],
    ['users list', userList],
    ['keys list', keyList],
    ['clients list', clientList],
  ]) {
    t.diagnostic(`${command}\n${text}`);
  }
});

test('client list reports disconnected without changing the saved status', async (t) => {
  const { cli, paths, connectRelay, expose, tokens, logIn } = await startCliHub(t);
  await logIn();
  await connectRelay('fixture', [online('files', ['read'])]);
  const { hostname } = await expose('files');

  await tokens.issue(hostname);

  const [client] = JSON.parse((await cli('clients list --json')).stdout);
  assert.equal(client.disconnectedAt, null);

  const db = openDatabase(paths.database);
  t.after(() => db.destroy());
  await db
    .updateTable('credentials')
    .set({ disconnected_at: '2026-01-01T00:00:00.000Z' })
    .where('id', '=', client.id)
    .execute();
  assert.match((await cli('clients list')).stdout, /^Claude\tactive \(disconnected\)\t/);
  await db
    .updateTable('credentials')
    .set({ last_used_at: '2026-01-01T00:00:01.000Z' })
    .where('id', '=', client.id)
    .execute();
  assert.doesNotMatch((await cli('clients list')).stdout, /disconnected/);
});

test('activity CLI filters history by name or ID and keeps unsafe characters out of text tables', async (t) => {
  const h = await startCliHub(t);
  await h.logIn();
  await h.connectRelay('demo', [online('files', ['read'])]);
  const mcp = await h.expose('files');
  h.tokens.clients.set('client_sample', {
    name: 'DemoClient',
    redirectUris: ['https://app.example.com/callback'],
  });

  const token = await h.tokens.issue(mcp.hostname, { client_id: 'client_sample' });
  await h.mcp(mcp.hostname, token, 'tools/list');

  const {
    items: [client],
  } = (await h.owner('GET', '/api/v1/clients')).body;
  const cli = async (args: string): Promise<string> => {
    const result = await h.cli(args);
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  assert.equal(client.status, 'active');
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
  const hub = await startGroupCliHub(t);
  const { run, list, workos, tokens } = hub;
  const name = 'Demo\nClient\t\u001b[31mred\u001b[0m';
  tokens.clients.set('client_claude', { name, redirectUris: ['https://claude.ai/callback'] });
  const reader = workos.state.users.find(({ id }) => id === 'user_reader');
  assert.ok(reader);
  Object.assign(reader, { first_name: name, last_name: null });

  const files = JSON.parse(await run('mcps list --json')).find((entry: { name: string }) => entry.name === 'files');
  await seedLegacyClient(hub, reader.id, reader.email, name, files.id);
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
  const h = await startCliHub(t);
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
