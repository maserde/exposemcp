import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Client } from '@exposemcp/console/api/generated/client/index.ts';
import type { Changes, Invitation } from '@exposemcp/console/data/changes.ts';
import { db, hub as hubInfo } from '@exposemcp/console/data/store.ts';
import type { Config, Grant, Mcp, User } from '@exposemcp/console/data/types.ts';
import { signIn, type TestHub } from '@exposemcp/console/testing/sign-in.ts';
import { startDummyMcp } from '@exposemcp/dummy-mcp/start-dummy-mcp.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import { pairWithHub, saveManagementLevel } from '@exposemcp/relay/pairing/pairing.ts';
import { relayPaths } from '@exposemcp/relay/paths.ts';
import { Relay } from '@exposemcp/relay/relay.ts';
import pino from 'pino';
import { hubChanges } from './changes.ts';
import { loadConfiguration, loadLists, loadOwnAccess } from './load.ts';

const HOUR_MS = 3_600_000;
interface Started {
  hub: TestHub;
  client: Client;
  changes: Changes;
}

/** Starts a Hub and signs in as the owner. */
async function start(t: TestContext): Promise<Started> {
  const hub = await startTestHub(t);
  const client = await signIn(hub, 'owner');
  Object.assign(hubInfo, { actions: null, ownerEmail: 'owner@example.com' });
  return { hub, client, changes: hubChanges(client) };
}

/** Pairs a real Relay with the token of the console. */
async function pairRelay(t: TestContext, hubUrl: string, token: string): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'console-relay-'));
  const paths = relayPaths(dir);
  await pairWithHub(paths.pairing, hubUrl, token);
  await saveManagementLevel(paths.pairing, 'url');
  const relay = new Relay({ paths, env: {}, logger: pino({ level: 'silent' }), pollIntervalMs: 35 });
  t.after(async () => {
    await relay.close();
    await rm(dir, { recursive: true, force: true });
  });
  await relay.start();
}

/** Starts a web server that only remembers the Authorization headers that it got. */
async function startRecorder(t: TestContext): Promise<{ url: string; seen: Set<string | undefined> }> {
  const seen = new Set<string | undefined>();
  const server = createServer((request, response) => {
    seen.add(request.headers.authorization);
    response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, seen };
}

/** Reads the lists again and returns an MCP. */
async function readMcp(client: Client, name: string): Promise<Mcp> {
  assert.deepEqual(await loadLists(client), { problems: [], signedOut: false });
  return db.mcps.find((mcp) => mcp.name === name)!;
}

/** Connects a Relay with one MCP and returns access to one of its tools. */
async function startWithTool(t: TestContext): Promise<Started & { access: Grant[] }> {
  const started = await start(t);
  await started.hub.connectRelay('home', [online('files', ['read', 'write'])]);
  const { id: mcpId } = await readMcp(started.client, 'files');
  const toolIds = [db.tools.find(({ name }) => name === 'read')!.id];
  return { ...started, access: [{ mcpId, toolIds, includeFutureTools: false }] };
}

test('the console pairs a Relay, then adds, changes and removes an MCP on it', { timeout: 20_000 }, async (t) => {
  const { hub, client, changes } = await start(t);
  const target = await startDummyMcp({ port: 0 });
  t.after(() => target.close());
  const recorder = await startRecorder(t);

  const relayId = await changes.addRelay('home');
  await pairRelay(t, hub.url, await changes.pairingToken(relayId));
  await waitFor(async () => {
    await loadLists(client);
    return db.relays[0]?.managementLevel === 'url';
  });

  const config: Config = { kind: 'url', url: target.url, type: 'http', headers: [] };
  const id = await changes.addMcp({ relayId, name: 'dummy', config, secrets: {} });
  await waitFor(async () => (await readMcp(client, 'dummy')).status === 'online');
  await changes.updateMcp(db.mcps[0]!, { hostname: 'mcp-tools.example.com', exposed: true });
  await changes.updateMcp(db.mcps[0]!, { logInputs: true });
  const added = await readMcp(client, 'dummy');
  assert.deepEqual(
    [added.id, added.exposed, added.hostname, added.logInputs],
    [id, true, 'mcp-tools.example.com', true],
  );

  await loadConfiguration(client, added);
  const shown = { ...added };
  assert.deepEqual([shown.config, shown.secretNames], [config, []]);
  const header = { name: 'Authorization', value: 'Bearer ${TOKEN}' };
  const moved: Config = { kind: 'url', url: recorder.url, type: 'http', headers: [header] };
  await assert.rejects(changes.replaceConfiguration(shown, moved, {}), {
    code: 'validation_failed',
    message: /secrets: Missing secrets: TOKEN\./,
  });
  await changes.replaceConfiguration(shown, moved, { TOKEN: 'typed-in-the-browser' });
  // Only the Relay can read the secret, and it sends it to the MCP.
  await waitFor(() => recorder.seen.has('Bearer typed-in-the-browser'));
  const changed = await readMcp(client, 'dummy');
  assert.equal(changed.exposed, false);
  await loadConfiguration(client, changed);
  assert.deepEqual([changed.config, changed.secretNames], [moved, ['TOKEN']]);

  // The form still shows the first configuration, so it must not replace the newer one.
  await assert.rejects(changes.replaceConfiguration(shown, config, {}), { status: 409 });

  await changes.uninstallMcp(changed);
  await waitFor(async () => (await readMcp(client, 'dummy')).status === 'offline');
  await changes.forgetMcp(db.mcps[0]!);
  await changes.removeRelay(db.relays[0]!);
  await loadLists(client);
  assert.deepEqual([db.mcps, db.relays], [[], []]);
});

test('the console changes the access of people, groups and API keys', async (t) => {
  const { hub, client, changes, access } = await startWithTool(t);
  await hub.expose('files');

  const groupId = await changes.addGroup('team', access);
  await changes.updateGroup(groupId, { name: 'family', label: 'Our family', access }, access);
  const none = { access: [], mcpToolGroupIds: [] };
  const inGroup = { access: [], mcpToolGroupIds: [groupId] };
  assert.deepEqual(await changes.addUser('ana@example.com', inGroup), { status: 'sent' });
  const made = await changes.addKey('script', Date.now() + HOUR_MS, { access, mcpToolGroupIds: [] });
  const call = { name: 'read', arguments: {} };
  const answer = await hub.mcp('mcp-files.example.com', made.key, 'tools/call', call);
  assert.equal(answer.body.result.content[0].text, 'ran read');

  await loadLists(client);
  const [group] = db.groups;
  assert.deepEqual([group!.name, group!.label, group!.userCount], ['family', 'Our family', 1]);
  assert.deepEqual(group!.access, access);
  const ana = db.users[0]!;
  await changes.saveAccess('user', ana.id, { access, mcpToolGroupIds: [] }, ana);
  // The page still shows the group, so the Hub refuses to overwrite the newer choice.
  await assert.rejects(changes.saveAccess('user', ana.id, inGroup, ana), { status: 409 });
  await changes.saveAccess('key', made.id, inGroup, none);

  const prefixes = [{ mcpId: access[0]!.mcpId, prefix: 'docs' }];
  await changes.saveGroupLink(group!, { enabled: true, slug: 'home', prefixes });
  await loadLists(client);
  assert.equal(db.groups[0]!.link.enabled, true);
  assert.match(db.groups[0]!.link.hostname!, /^mcp-home\./);
  assert.deepEqual(db.groups[0]!.prefixes, prefixes);
  assert.deepEqual([db.users[0]!.access, db.users[0]!.mcpToolGroupIds], [access, []]);
  assert.deepEqual([db.keys[0]!.access, db.keys[0]!.mcpToolGroupIds], [[], [groupId]]);

  await changes.revokeKey(made.id);
  assert.equal((await hub.mcp('mcp-files.example.com', made.key, 'tools/call', call)).status, 401);
  await changes.removeKey(made.id);
  await changes.removeUser(ana);
  await changes.removeGroup(db.groups[0]!);
  await loadLists(client);
  assert.deepEqual([db.keys, db.users, db.groups], [[], [], []]);
});

test('an invitation that fails is not an error, because the person is on the list', async (t) => {
  const { hub, client, changes, access } = await startWithTool(t);
  hub.workos.state.invitationRefusals.set('ana@example.com', 'email_not_allowed');
  const first: Invitation = await changes.addUser('ana@example.com', { access, mcpToolGroupIds: [] });
  assert.equal(first.status, 'failed');
  await loadLists(client);
  assert.equal(db.users.length, 1);

  hub.workos.state.invitationRefusals.clear();
  assert.deepEqual(await changes.inviteUser(db.users[0] as User), { status: 'sent' });
});

test('the console blocks an app, and a listed person disconnects their own', async (t) => {
  const { hub, client, changes, access } = await startWithTool(t);
  await hub.expose('files');
  await changes.addUser('ana@example.com', { access, mcpToolGroupIds: [] });
  hub.workos.state.users.push({ id: 'user_ana', email: 'ana@example.com', email_verified: true });
  const token = await hub.tokens.issue('mcp-files.example.com', { sub: 'user_ana' });
  const list = async (): Promise<number> => (await hub.mcp('mcp-files.example.com', token, 'tools/list')).status;
  assert.equal(await list(), 200);

  await loadLists(client);
  const app = db.clients[0]!;
  await changes.setClientStatus(app, 'revoked');
  assert.notEqual(await list(), 200);
  await changes.setClientStatus(app, 'active');
  assert.equal(await list(), 200);

  const ana = await signIn(hub, 'ana');
  const own = await loadOwnAccess(ana);
  await hubChanges(ana).disconnectOwnClient(own.clients[0]!.id);
  assert.notEqual(await list(), 200);
});

test('reviewed tools leave the list of new tools', async (t) => {
  const { hub, client, changes } = await start(t);
  const relay = await hub.connectRelay('home', [online('files', ['read'])]);
  relay.report([online('files', ['read', 'write', 'remove'])]);
  await waitFor(async () => {
    await loadLists(client);
    return db.tools.length === 3;
  });
  const open = db.tools.filter(({ review }) => review !== 'reviewed').map(({ id }) => id);
  assert.ok(open.length >= 2);
  await changes.reviewTools(open);
  await loadLists(client);
  assert.deepEqual(
    db.tools.map(({ review }) => review),
    ['reviewed', 'reviewed', 'reviewed'],
  );
});

test('the settings reach the Hub, and its checks come back as a text', async (t) => {
  const { hub, client, changes } = await start(t);
  await changes.replaceHubKey();
  await changes.repairAddresses();
  const { clientId, authkitUrl, apiKey } = hub.workos.settings;
  await changes.saveIntegration('workos', { clientId, authkitUrl, apiKey });
  await assert.rejects(changes.saveIntegration('loki', { url: 'not-an-address' }), {
    code: 'validation_failed',
    message: /url: /,
  });
  await loadLists(client);
  assert.equal(db.integrations.find(({ name }) => name === 'loki')?.configured, false);
});

test('a sensitive change needs a login from the last minutes', async (t) => {
  const { hub, access } = await startWithTool(t);
  const old = hubChanges(await signIn(hub, 'owner', Date.now() - HOUR_MS));
  await assert.rejects(old.addGroup('team', access), { status: 403, code: 'fresh_login_needed' });
  const fresh = hubChanges(await signIn(hub, 'owner'));
  assert.match(await fresh.addGroup('team', access), /^\w+/);
});
