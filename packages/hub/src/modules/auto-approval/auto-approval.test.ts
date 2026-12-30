import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Browser } from '@exposemcp/hub/testing/oauth-browser.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
type ExposedMcp = Awaited<ReturnType<TestHub['expose']>>;

interface AutoApprovalFixture extends TestHub {
  files: ExposedMcp;
  db: ExposedMcp;
  connect: (mcp: Pick<ExposedMcp, 'hostname'>, claims?: Record<string, unknown>) => Promise<any>;
  clients: () => Promise<any>;
}

const PATH = '/api/v1/auto-approval';

const ALWAYS_ON = { enabled: true, mcpIds: null };

/** Starts a logged-in Hub with two exposed MCPs and helpers to connect clients of the owner. */
async function setup(t: TestContext): Promise<AutoApprovalFixture> {
  const hub = await startTestHub(t);
  await hub.connectRelay('home', [online('files', ['read', 'write']), online('db', ['query'])]);
  const [files, db] = [await hub.expose('files'), await hub.expose('db')];
  await hub.logIn();
  const connect = async (
    { hostname }: Pick<ExposedMcp, 'hostname'>,
    claims: Record<string, unknown> = {},
  ): Promise<any> => (await hub.mcp(hostname, await hub.tokens.issue(hostname, claims), 'tools/list')).body;
  const clients = async (): Promise<any> => (await hub.owner('GET', '/api/v1/clients')).body.items;

  return { ...hub, files, db, connect, clients };
}

test('GET always shows auto-approval on for every MCP', async (t) => {
  const { owner } = await setup(t);

  const response = await owner('GET', PATH);

  assert.deepEqual([response.status, response.body], [200, ALWAYS_ON]);
});

test('PUT without a list or with mcpIds null answers like GET and changes nothing', async (t) => {
  const { owner, files, connect, clients } = await setup(t);
  await connect(files);
  const before = await clients();

  const empty = await owner('PUT', PATH, { body: {} });
  const nothing = await owner('PUT', PATH, { body: { mcpIds: null } });

  assert.deepEqual([empty.status, empty.body], [200, ALWAYS_ON]);
  assert.deepEqual([nothing.status, nothing.body], [200, ALWAYS_ON]);
  assert.deepEqual(await clients(), before);
  assert.deepEqual((await owner('GET', PATH)).body, ALWAYS_ON);
});

test('PUT with a list of MCPs answers 409 auto_approval_always_on and clients of the owner still connect', async (t) => {
  const { owner, files, db, connect, clients } = await setup(t);

  const response = await owner('PUT', PATH, { body: { mcpIds: [files.id] } });

  assert.equal(response.status, 409);
  assert.equal(response.body.code, 'auto_approval_always_on');
  assert.match(response.body.detail, /connect without approval/);
  assert.match(response.body.detail, /Limit or block one client/);
  assert.deepEqual((await owner('GET', PATH)).body, ALWAYS_ON);
  assert.equal((await connect(db)).result.tools.length, 1);
  assert.equal((await clients()).length, 1);
});

test('DELETE answers 409 auto_approval_always_on, also twice, and clients of the owner still connect', async (t) => {
  const { owner, files, connect } = await setup(t);

  const first = await owner('DELETE', PATH);
  const second = await owner('DELETE', PATH);

  assert.deepEqual([first.status, first.body.code], [409, 'auto_approval_always_on']);
  assert.deepEqual([second.status, second.body.code], [409, 'auto_approval_always_on']);
  assert.deepEqual((await owner('GET', PATH)).body, ALWAYS_ON);
  assert.equal((await connect(files)).result.tools.length, 2);
});

test('PUT still validates the body', async (t) => {
  const { owner } = await setup(t);

  const empty = await owner('PUT', PATH, { body: { mcpIds: [] } });
  const extra = await owner('PUT', PATH, { body: { other: true } });

  assert.deepEqual([empty.status, empty.body.errors[0].field], [422, 'mcpIds']);
  assert.equal(extra.status, 422);
});

test('lets apps of the owner in, each only to the MCP that it asks for', async (t) => {
  const { files, db, connect, clients, events } = await setup(t);

  // Repeated logins share the original registration.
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
});

test('never emits a waiting event', async (t) => {
  const { files, connect, events } = await setup(t);

  assert.ok((await connect(files)).result);
  assert.equal((await connect(files, { client_id: 'later' })).result.tools.length, 2);

  assert.equal(events.filter(({ event }) => event === 'client_needs_approval').length, 0);
});

test('does not let an app in while the MCP has no known tools', async (t) => {
  const hub = await setup(t);
  const { connectRelay, expose, connect, clients, owner, events } = hub;
  const relay = await connectRelay('office', [{ ...online('ide', []), status: 'offline' }]);
  const ide = await expose('ide');
  const browser = new Browser(hub);
  browser.resource = `https://${ide.hostname}/mcp`;
  await browser.register();

  assert.equal((await browser.decide(await browser.login())).status, 403);
  assert.deepEqual(await clients(), []);
  assert.ok(events.some(({ event, requestId }) => event === 'client_not_admitted' && requestId));

  relay.report([online('ide', ['open'])]);
  await waitFor(async () => (await owner('GET', `/api/v1/mcps/${ide.id}/tools`)).body.items.length === 1);
  assert.equal((await connect(ide)).result.tools.length, 1, 'it works after connecting again');
});

test('a blocked client stays blocked', async (t) => {
  const hub = await setup(t);
  const { files, clients, owner } = hub;
  const token = await hub.tokens.issue(files.hostname);
  const { id } = (await clients()).find(({ userId }: { userId: string }) => userId === 'user_owner');
  await owner('PATCH', `/api/v1/clients/${id}`, { body: { status: 'revoked' } });

  const response = await hub.mcp(files.hostname, token, 'tools/list');

  assert.equal(response.body.code, 'access_denied');
});
