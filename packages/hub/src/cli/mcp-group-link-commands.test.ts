import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { startGroupCliHub } from '@exposemcp/hub/testing/start-cli-hub.ts';
import { online } from '@exposemcp/hub/testing/start-test-hub.ts';
import { mcpToolGroupCommands } from './mcp-tool-group-commands.ts';
import { OwnerApi } from './owner-api.ts';

type GroupHub = Awaited<ReturnType<typeof startGroupCliHub>>;

interface GroupCounts {
  userCount: number;
  apiKeyCount: number;
  clientCount: number;
}

const LINK_URL = 'https://mcp-monitoring.example.com/mcp';
const LONG_PREFIX = 'p'.repeat(40);

/** Gives the Hub of the test a real domain, as in production, so that link addresses use example.com. */
async function useExampleDomain(hub: GroupHub, t: TestContext): Promise<void> {
  const db = openDatabase(hub.paths.database);
  t.after(() => db.destroy());
  const settings = new SettingsRepository(db);
  const saved = await settings.find('hub');
  assert.ok(saved && typeof saved === 'object');

  await settings.save('hub', { ...saved, publicUrl: 'https://hub.example.com' });
}

/** Starts a CLI Hub with the example domain and the group "team" that holds the MCPs "files" and "reports". */
async function startTeamHub(t: TestContext): Promise<GroupHub> {
  const hub = await startGroupCliHub(t);
  await useExampleDomain(hub, t);
  await hub.run('mcp-tool-groups create team');
  await hub.run('mcp-tool-groups allow team --mcp files --mcp reports');

  return hub;
}

/** Adds an exposed MCP "lab" with one tool and the group "longs" that holds it. The link of the group is on. */
async function startLongNameHub(t: TestContext, toolLength: number): Promise<{ hub: GroupHub; output: string }> {
  const hub = await startGroupCliHub(t);
  await hub.connectRelay('lab', [online('lab', ['x'.repeat(toolLength)])]);
  await useExampleDomain(hub, t);
  await hub.run('mcps expose lab --hostname mcp-lab.example.com');
  await hub.run('mcp-tool-groups create longs');
  await hub.run('mcp-tool-groups allow longs --mcp lab');

  return { hub, output: await hub.run(`mcp-tool-groups link enable longs --prefix lab=${LONG_PREFIX}`) };
}

/** Builds a group as the owner API returns it, with the given counts of people who have it. */
function groupWithCounts(counts: GroupCounts): object {
  return {
    id: 'agr_counts',
    name: 'counts',
    access: [{ mcpId: 'mcp_files', toolIds: [], includeFutureTools: false }],
    link: { enabled: false, hostname: null, url: null },
    prefixes: [],
    hiddenMcpIds: [],
    ...counts,
  };
}

/** Runs allow or disallow against a fake owner API and returns the order of reads, affected lines and writes. */
async function changeEvents(t: TestContext, command: 'allow' | 'disallow', counts: GroupCounts): Promise<string[]> {
  const api = new OwnerApi('unused');
  const group = groupWithCounts(counts);
  const events: string[] = [];
  t.mock.method(api, 'list', async (path: string): Promise<object[]> => {
    if (path === '/api/v1/mcps') {
      return [{ id: 'mcp_files', name: 'files' }];
    }

    return path === '/api/v1/mcp-tool-groups' ? [group] : [];
  });
  t.mock.method(api, 'call', async (method: string, _path: string, _body?: object): Promise<object> => {
    events.push(method);

    return group;
  });
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array): boolean => {
    const text = String(chunk).trim();
    if (text.startsWith('This change affects')) {
      events.push(text);
    }

    return true;
  });

  await mcpToolGroupCommands[`mcp-tool-groups ${command}`]!.run({
    api,
    args: ['counts'],
    options: { mcp: ['files'] },
    paths: hubPaths('unused'),
  });

  return events;
}

test('link enable with slug, label and two prefixes prints the address', async (t) => {
  const { run } = await startTeamHub(t);

  const output = await run(
    'mcp-tool-groups link enable team --slug monitoring --label Monitoring --prefix files=fs --prefix reports=rp',
  );

  assert.match(output, new RegExp(`^Address: ${LINK_URL.replaceAll('.', '\\.')}$`, 'm'));
});

test('list and show display the enabled link, its label and its prefixes', async (t) => {
  const { run } = await startTeamHub(t);
  await run(
    'mcp-tool-groups link enable team --slug monitoring --label Monitoring --prefix files=fs --prefix reports=rp',
  );

  const listing = await run('mcp-tool-groups list');
  const shown = await run('mcp-tool-groups show team');

  assert.match(
    listing,
    /^team\t[^\t]+\t0 users\t0 API keys\t0 clients\thttps:\/\/mcp-monitoring\.example\.com\/mcp\tagr_/m,
  );
  assert.match(shown, /^Label: Monitoring$/m);
  assert.match(shown, /^Link: https:\/\/mcp-monitoring\.example\.com\/mcp$/m);
  assert.match(shown, /^files\tfs\t/m);
  assert.match(shown, /^reports\trp\t/m);
});

test('link disable keeps the group and shows the saved address', async (t) => {
  const { run } = await startTeamHub(t);
  await run('mcp-tool-groups link enable team --slug monitoring');

  const output = await run('mcp-tool-groups link disable team');

  assert.match(output, /is off\. The group and all access stay\./);
  assert.match(
    await run('mcp-tool-groups show team'),
    /^Link: off \(saved address: https:\/\/mcp-monitoring\.example\.com\/mcp\)$/m,
  );
  assert.match(await run('mcp-tool-groups list'), /\t0 clients\t-\tagr_/);
  assert.match(await run('mcp-tool-groups show team'), /^files\tfiles\t/m);
});

test('an empty label removes the label', async (t) => {
  const { run } = await startTeamHub(t);
  await run('mcp-tool-groups link enable team --label Monitoring');
  assert.match(await run('mcp-tool-groups show team'), /^Label: Monitoring$/m);

  await run('mcp-tool-groups link enable team --label=');

  assert.match(await run('mcp-tool-groups show team'), /^Label: -$/m);
});

test('an empty prefix sets the MCP name again', async (t) => {
  const { run } = await startTeamHub(t);
  await run('mcp-tool-groups link enable team --prefix files=fs');
  assert.match(await run('mcp-tool-groups show team'), /^files\tfs\t/m);

  await run('mcp-tool-groups link enable team --prefix files=');

  assert.match(await run('mcp-tool-groups show team'), /^files\tfiles\t/m);
});

test('a prefix for an MCP that does not exist is refused', async (t) => {
  const { cli } = await startTeamHub(t);

  const result = await cli('mcp-tool-groups link enable team --prefix missing=x');

  assert.equal(result.code, 1);
  assert.match(result.stderr, /There is no MCP named "missing"\./);
});

test('a prefix for an MCP outside the group is refused', async (t) => {
  const { cli, run } = await startTeamHub(t);
  await run('mcp-tool-groups create solo');
  await run('mcp-tool-groups allow solo --mcp files');

  const result = await cli('mcp-tool-groups link enable solo --prefix reports=rp');

  assert.equal(result.code, 1);
  assert.match(result.stderr, /The MCP "reports" is not in the MCP tool group "solo"\./);
});

test('a prefix without an equals sign is refused', async (t) => {
  const { cli } = await startTeamHub(t);

  const result = await cli('mcp-tool-groups link enable team --prefix files');

  assert.equal(result.code, 1);
  assert.match(result.stderr, /Use --prefix "<mcp>=<prefix>"/);
});

test('a prefix with an empty value is refused', async (t) => {
  const { cli } = await startTeamHub(t);

  const result = await cli('mcp-tool-groups link enable team --prefix=');

  assert.equal(result.code, 1);
  assert.equal(result.stderr, "A value for '--prefix' must not be empty. Check the commas.\n");
});

test('a different slug is refused while the link is on and nothing is changed', async (t) => {
  const { cli, run } = await startTeamHub(t);
  await run('mcp-tool-groups link enable team --slug monitoring');

  const result = await cli('mcp-tool-groups link enable team --slug other --label Changed');

  assert.equal(result.code, 1);
  assert.match(result.stderr, /Disable the link first before changing its slug\./);
  const shown = await run('mcp-tool-groups show team');
  assert.match(shown, /^Label: -$/m);
  assert.match(shown, /^Link: https:\/\/mcp-monitoring\.example\.com\/mcp$/m);
});

test('a hidden MCP and a mixed group are warned about when the link is enabled', async (t) => {
  const { run } = await startTeamHub(t);

  const output = await run('mcp-tool-groups link enable team');

  assert.match(
    output,
    /^Warning: the link leaves out hidden MCPs: reports\. To expose one, run "hub mcps expose <mcp>"\.$/m,
  );
  assert.match(output, /^Warning: this group has more than one MCP\. /m);
});

test('a group with one exposed MCP gets no warning', async (t) => {
  const { run } = await startTeamHub(t);
  await run('mcp-tool-groups create solo');
  await run('mcp-tool-groups allow solo --mcp files');

  const output = await run('mcp-tool-groups link enable solo');

  assert.doesNotMatch(output, /Warning/);
});

test('allow, disallow and show repeat the hidden MCP warning but not the mixed group warning', async (t) => {
  const { run } = await startTeamHub(t);
  await run('mcp-tool-groups link enable team');

  const outputs = [
    await run('mcp-tool-groups allow team --mcp files --mcp reports'),
    await run('mcp-tool-groups show team'),
    await run('mcp-tool-groups disallow team --mcp files'),
  ];

  for (const output of outputs) {
    assert.match(output, /^Warning: the link leaves out hidden MCPs: reports\./m);
    assert.doesNotMatch(output, /more than one MCP/);
  }
});

test('no warning appears while the link is off', async (t) => {
  const { run } = await startTeamHub(t);

  const outputs = [await run('mcp-tool-groups show team'), await run('mcp-tool-groups allow team --mcp files')];

  for (const output of outputs) {
    assert.doesNotMatch(output, /Warning/);
  }
});

test('a tool name with 65 characters is warned about and one with 64 is not', async (t) => {
  const long = await startLongNameHub(t, 24);
  const exact = await startLongNameHub(t, 23);

  assert.match(
    long.output,
    new RegExp(`^Warning: these tool names have more than 64 characters: ${LONG_PREFIX}_${'x'.repeat(24)}\\. `, 'm'),
  );
  assert.doesNotMatch(exact.output, /Warning/);
});

test('with --json stdout stays valid JSON and the warnings go to stderr', async (t) => {
  const { cli } = await startTeamHub(t);

  const result = await cli('mcp-tool-groups link enable team --json');

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).link.enabled, true);
  assert.match(result.stderr, /^Warning: the link leaves out hidden MCPs: reports\./m);
  assert.match(result.stderr, /^Warning: this group has more than one MCP\./m);
});

test('the affected line names users, API keys and clients in singular and plural', async (t) => {
  const events = await changeEvents(t, 'allow', { userCount: 2, apiKeyCount: 1, clientCount: 3 });

  assert.deepEqual(events, ['GET', 'This change affects 2 users, 1 API key and 3 clients.', 'PATCH']);
});

test('the affected line with one kind of owner lists only that kind', async (t) => {
  const events = await changeEvents(t, 'allow', { userCount: 1, apiKeyCount: 0, clientCount: 0 });

  assert.deepEqual(events, ['GET', 'This change affects 1 user.', 'PATCH']);
});

test('the affected line with two kinds joins them with and', async (t) => {
  const events = await changeEvents(t, 'disallow', { userCount: 0, apiKeyCount: 2, clientCount: 1 });

  assert.deepEqual(events, ['GET', 'This change affects 2 API keys and 1 client.', 'PATCH']);
});

test('no affected line is written when nobody has the group', async (t) => {
  const events = await changeEvents(t, 'allow', { userCount: 0, apiKeyCount: 0, clientCount: 0 });

  assert.deepEqual(events, ['GET', 'PATCH']);
});

test('the old command name access-groups can enable a link', async (t) => {
  const { run } = await startTeamHub(t);

  const output = await run('access-groups link enable team --slug legacy');

  assert.match(output, /^Address: https:\/\/mcp-legacy\.example\.com\/mcp$/m);
});
