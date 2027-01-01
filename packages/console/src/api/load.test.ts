import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type Client, createClient } from '@exposemcp/console/api/generated/client/index.ts';
import { db, hub as hubInfo } from '@exposemcp/console/data/store.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import {
  dataOf,
  loadAddresses,
  loadCalls,
  loadConfiguration,
  loadLists,
  loadOwnAccess,
  readAll,
  toConfig,
} from './load.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;

/** Signs in as a person and returns the API client of their browser. */
async function signIn(hub: TestHub, name: string): Promise<Client> {
  hub.workos.state.user = { id: `user_${name}`, email: `${name}@example.com`, email_verified: true };
  // The Hub refuses a login from before the person was added to the list.
  hub.workos.state.authTime = Math.floor(Date.now() / 1000);
  const { cookies } = await hub.logIn();
  const cookie = cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ');

  return createClient({ baseUrl: hub.url, headers: { cookie, origin: hub.url } });
}

/** Starts a Hub with one public and one private MCP, and a person who may use one tool. */
async function startFilledHub(t: TestContext): Promise<{ hub: TestHub; owner: Client }> {
  const hub = await startTestHub(t);
  const owner = await signIn(hub, 'owner');
  await hub.connectRelay('home', [online('files', ['read', 'write']), online('db', ['query'])]);
  const { id: mcpId } = await hub.expose('files');
  const tools = (await hub.owner('GET', `/api/v1/mcps/${mcpId}/tools`)).body.items as { id: string; name: string }[];
  const access = [{ mcpId, toolIds: [tools.find(({ name }) => name === 'read')!.id], includeFutureTools: false }];
  const group = await hub.owner('POST', '/api/v1/mcp-tool-groups', { body: { name: 'team', access } });
  await hub.owner('POST', '/api/v1/users', {
    body: { email: 'ana@example.com', mcpToolGroupIds: [group.body.id] },
  });
  Object.assign(hubInfo, { actions: null, ownerEmail: 'owner@example.com' });

  return { hub, owner };
}

test('the pages get every list of a real Hub', async (t) => {
  const { owner } = await startFilledHub(t);
  assert.deepEqual(await loadLists(owner), { problems: [], signedOut: false });

  assert.deepEqual(
    db.relays.map(({ name, status }) => [name, status]),
    [['home', 'online']],
  );
  assert.deepEqual(db.mcps.map(({ name, exposed, hostname }) => [name, exposed, hostname]).sort(), [
    ['db', false, null],
    ['files', true, 'mcp-files.example.com'],
  ]);
  assert.deepEqual(db.tools.map(({ name }) => name).sort(), ['query', 'read', 'write']);
  assert.deepEqual(
    db.groups.map(({ name, userCount }) => [name, userCount]),
    [['team', 1]],
  );
  assert.deepEqual(
    db.users.map(({ email, invitation }) => [email, invitation]),
    [['ana@example.com', null]],
  );
  assert.equal(db.integrations.find(({ name }) => name === 'workos')?.configured, true);
  assert.equal(typeof db.relays[0]!.pairedAt, 'number');
});

test('a person with a custom role gets only the lists that the role allows', async (t) => {
  const { hub } = await startFilledHub(t);
  const actions = ['relays.read'];
  const role = await hub.owner('POST', '/api/v1/roles', { body: { name: 'viewer', actions } });
  const users = (await hub.owner('GET', '/api/v1/users')).body.items as { id: string }[];
  await hub.owner('PUT', `/api/v1/users/${users[0]!.id}/role`, { body: { roleId: role.body.id } });
  const ana = await signIn(hub, 'ana');

  Object.assign(db, { relays: [], mcps: [] });
  hubInfo.actions = actions;
  assert.deepEqual(await loadLists(ana), { problems: [], signedOut: false });
  assert.equal(db.relays.length, 1);
  assert.equal(db.mcps.length, 0);

  // The Hub decides, not the console: a list that the role does not allow is a problem with a name.
  hubInfo.actions = ['mcps.read'];
  const { problems, signedOut } = await loadLists(ana);
  assert.equal(signedOut, false);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /^MCPs, Tools: ./);
});

test('a listed person sees only their own access', async (t) => {
  const { hub } = await startFilledHub(t);
  const access = await loadOwnAccess(await signIn(hub, 'ana'));
  assert.equal(access.email, 'ana@example.com');
  assert.deepEqual(
    access.mcps.map(({ name, url, tools }) => [name, url, tools.map((tool) => tool.name)]),
    [['files', 'https://mcp-files.example.com/mcp', ['read']]],
  );
  assert.deepEqual(access.clients, []);
});

test('an ended session and an offline Hub are different problems', async (t) => {
  const { hub } = await startFilledHub(t);
  assert.equal((await loadLists(createClient({ baseUrl: hub.url }))).signedOut, true);

  const offline = createClient({ baseUrl: 'http://127.0.0.1:1' });
  const before = db.relays.length;
  const { problems, signedOut } = await loadLists(offline);
  assert.equal(signedOut, false);
  assert.deepEqual(problems, [
    'Relays, MCPs, Tools, Apps, API keys, People, MCP tool groups, Integrations: ' +
      'The Hub did not answer. Check your connection and try again.',
  ]);
  assert.equal(db.relays.length, before);
});

test('the public addresses are checked apart from the lists', async (t) => {
  const { owner } = await startFilledHub(t);
  await loadAddresses(createClient({ baseUrl: 'http://127.0.0.1:1' }));
  assert.equal(hubInfo.addressCheck, 'failed');
  await loadAddresses(owner);
  assert.equal(hubInfo.addressCheck, 'done');
  assert.ok(db.addresses.some(({ type }) => type === 'redirect_uri'));
});

test('a configuration that the Relay refuses is an error with the text of the Hub', async (t) => {
  const { owner } = await startFilledHub(t);
  await loadLists(owner);
  await assert.rejects(loadConfiguration(owner, db.mcps[0]!), (error: Error) => error.message.length > 0);
  assert.equal(db.mcps[0]!.config, null);
});

test('tool calls come with their filter and in pages', async (t) => {
  const { hub, owner } = await startFilledHub(t);
  const [group] = (await hub.owner('GET', '/api/v1/mcp-tool-groups')).body.items as { id: string }[];
  const { body: key } = await hub.owner('POST', '/api/v1/api-keys', {
    body: { name: 'script', expiresAt: '2100-01-01T00:00:00.000Z', mcpToolGroupIds: [group!.id] },
  });
  const start = Date.now() - 1000;
  for (const name of ['read', 'read', 'write']) {
    await hub.mcp('mcp-files.example.com', key.key, 'tools/call', { name, arguments: {} });
  }
  await waitFor(async () => (await loadCalls(owner, {}, 10)).items.length === 3);

  const first = await loadCalls(owner, { credentialId: key.id, result: 'success', from: start }, 1);
  assert.deepEqual(
    first.items.map(({ tool, credentialName, time }) => [tool, credentialName, time >= start]),
    [['read', 'script', true]],
  );
  const second = await loadCalls(owner, { credentialId: key.id, result: 'success', from: start }, 1, first.nextCursor!);
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0]!.id, first.items[0]!.id);
  assert.deepEqual(
    (await loadCalls(owner, { result: 'denied' }, 10)).items.map(({ tool }) => tool),
    ['write'],
  );
});

test('all pages of a list are read', async () => {
  const pages: Record<string, { items: number[]; nextCursor: string | null }> = {
    first: { items: [1, 2], nextCursor: 'second' },
    second: { items: [3], nextCursor: null },
  };
  assert.deepEqual(await readAll(async ({ cursor = 'first' }) => ({ data: pages[cursor] })), [1, 2, 3]);
});

test('a problem without a text still says what to do', async () => {
  await assert.rejects(dataOf(Promise.resolve({ error: {} })), {
    message: 'The Hub did not answer. Check your connection and try again.',
  });
});

test('a configuration keeps its kind when the Relay hides the values', () => {
  const base = { revision: 'a'.repeat(64), secretNames: [] };
  assert.deepEqual(
    toConfig({
      ...base,
      hidden: false,
      transport: 'stdio',
      headerNames: [],
      envNames: ['LOG'],
      configuration: { command: 'uvx', args: ['mcp-server-time'], env: { LOG: 'debug' } },
    }),
    { kind: 'command', command: 'uvx', args: ['mcp-server-time'], env: [{ name: 'LOG', value: 'debug' }] },
  );
  assert.deepEqual(
    toConfig({
      ...base,
      hidden: true,
      transport: 'http',
      headerNames: ['Authorization'],
      envNames: [],
      configuration: null,
    }),
    { kind: 'url', url: '', type: 'http', headers: [{ name: 'Authorization', value: '' }] },
  );
  assert.equal(
    toConfig({ ...base, hidden: true, transport: null, headerNames: [], envNames: [], configuration: null }),
    null,
  );
});
