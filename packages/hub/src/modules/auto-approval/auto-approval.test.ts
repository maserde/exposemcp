import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { createHub } from '@exposemcp/hub/hub.ts';
import { setUpHub } from '@exposemcp/hub/setup/set-up-hub.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import pino from 'pino';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
type ExposedMcp = Awaited<ReturnType<TestHub['expose']>>;

interface AutoApprovalFixture extends TestHub {
  files: ExposedMcp;
  db: ExposedMcp;
  connect: (mcp: Pick<ExposedMcp, 'hostname'>, claims?: Record<string, unknown>) => Promise<any>;
  clients: () => Promise<any>;
}

const PATH = '/api/v1/auto-approval';

async function setup(t: TestContext): Promise<AutoApprovalFixture> {
  const hub = await startTestHub(t);
  await hub.connectRelay('home', [online('files', ['read', 'write']), online('db', ['query'])]);
  const [files, db] = [await hub.expose('files'), await hub.expose('db')];
  await hub.logIn();
  const connect = async (
    { hostname }: Pick<ExposedMcp, 'hostname'>,
    claims: Record<string, unknown> = {},
  ): Promise<any> => (await hub.mcp(hostname, await hub.workos.mcpToken(hostname, claims), 'tools/list')).body;
  const clients = async (): Promise<any> => (await hub.owner('GET', '/api/v1/clients')).body.items;
  return { ...hub, files, db, connect, clients };
}

test('lets apps of the owner in, each only to the MCP that it asks for', async (t) => {
  const { files, db, connect, clients, owner, events } = await setup(t);
  assert.equal((await connect(files)).code, 'client_not_approved', 'off by default');
  const turnedOn = await owner('PUT', PATH, { body: {} });
  assert.deepEqual([turnedOn.status, turnedOn.body], [200, { enabled: true, mcpIds: null }]);

  // An app that already waits, and several requests at the same time.
  const answers = await Promise.all([connect(files), connect(files), connect(files)]);
  assert.ok(answers.every(({ result }) => result.tools.length === 2));
  const [client] = await clients();
  assert.deepEqual([client.status, client.rememberApp], ['active', true]);
  assert.deepEqual(
    client.access.map(({ mcpId }: { mcpId: string }) => mcpId),
    [files.id],
  );
  // Claude uses the same app for all MCPs, so a second MCP is added to the first one.
  assert.equal((await connect(db)).result.tools.length, 1);
  assert.equal((await connect(files)).result.tools.length, 2);
  assert.ok(events.some(({ event, mcp }) => event === 'client_admitted' && mcp === 'db'));

  assert.equal((await owner('DELETE', PATH)).status, 204);
  assert.equal((await owner('DELETE', PATH)).status, 204, 'off twice is fine');
  assert.deepEqual((await owner('GET', PATH)).body, { enabled: false, mcpIds: null });
  assert.equal((await connect(files)).result.tools.length, 2, 'apps keep their access');
  assert.equal((await connect(files, { client_id: 'later' })).code, 'client_not_approved');
});

test('warns about an app that needs approval only when it really waits', async (t) => {
  const { files, connect, owner, events } = await setup(t);
  const waiting = (): TestHub['events'] => events.filter(({ event }) => event === 'client_needs_approval');
  await owner('PUT', PATH, { body: {} });
  assert.ok((await connect(files)).result);
  assert.equal(waiting().length, 0);

  await owner('DELETE', PATH);
  assert.equal((await connect(files, { client_id: 'later' })).code, 'client_not_approved');
  await connect(files, { client_id: 'later' });
  assert.equal(waiting().length, 1, 'only once for each app');
  assert.ok(waiting()[0]!.requestId);
});

test('does not let an app in while the MCP has no known tools', async (t) => {
  const { connectRelay, expose, connect, clients, owner, events } = await setup(t);
  const relay = await connectRelay('office', [{ ...online('ide', []), status: 'offline' }]);
  const ide = await expose('ide');
  await owner('PUT', PATH, { body: {} });
  assert.equal((await connect(ide)).code, 'client_not_approved');
  assert.equal((await clients())[0].status, 'pending');
  assert.ok(events.some(({ event, requestId }) => event === 'client_not_admitted' && requestId));

  relay.report([online('ide', ['open'])]);
  await waitFor(async () => (await owner('GET', `/api/v1/mcps/${ide.id}/tools`)).body.items.length === 1);
  assert.equal((await connect(ide)).result.tools.length, 1, 'it works after connecting again');
});

test('keeps other users, other MCPs and blocked apps out', async (t) => {
  const { files, db, connect, clients, owner, workos } = await setup(t);
  await owner('PUT', PATH, { body: { mcpIds: [files.id] } });
  assert.equal((await connect(db)).code, 'client_not_approved');
  workos.state.users.push({ id: 'user_other', email: 'other@example.com', email_verified: true });
  assert.equal((await connect(files, { sub: 'user_other' })).code, 'client_not_approved');

  assert.ok((await connect(files)).result);
  const { id } = (await clients()).find(({ userId }: { userId: string }) => userId === 'user_owner');
  await owner('PATCH', `/api/v1/clients/${id}`, { body: { status: 'revoked' } });
  assert.equal((await connect(files)).code, 'access_denied', 'a blocked app stays blocked');
  const unknown = await owner('PUT', PATH, { body: { mcpIds: ['nothing'] } });
  assert.deepEqual([unknown.status, unknown.body.errors[0].field], [422, 'mcpIds']);
});

test('stays on after a restart, but not for another owner', async (t) => {
  const { files, connect, owner, logIn, paths, url, workos } = await setup(t);
  await owner('PUT', PATH, { body: { mcpIds: [files.id] } });
  // Another Hub object on the same data reads what a restarted Hub reads.
  const restarted = await createHub({ paths, logger: pino({ level: 'silent' }), workosApi: workos.api });
  t.after(() => restarted.close());
  const { body } = await restarted.ownerServer.inject({ method: 'GET', url: PATH });
  assert.deepEqual(JSON.parse(body), { enabled: true, mcpIds: [files.id] });

  const setUpFor = (ownerEmail: string): Promise<void> =>
    setUpHub(paths, { publicUrl: url, ownerEmail, workos: workos.settings }, workos.api);
  await setUpFor('owner@example.com');
  assert.equal((await owner('GET', PATH)).body.enabled, false, 'the owner is not known before the login');
  await logIn();
  assert.equal((await owner('GET', PATH)).body.enabled, true, 'the same owner keeps the choice');
  assert.ok((await connect(files)).result);

  workos.state.user = { id: 'user_other', email: 'other@example.com', email_verified: true };
  await setUpFor('other@example.com');
  await logIn();
  assert.equal((await owner('GET', PATH)).body.enabled, false, 'a new owner decides again');
});
