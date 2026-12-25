import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { online, startTestHub } from '../testing/start-test-hub.ts';

const PATH = '/api/v1/approval-window';

async function setup(t: TestContext) {
  const hub = await startTestHub(t);
  await hub.connectRelay('home', [online('files', ['read', 'write']), online('db', ['query'])]);
  const [files, db] = [await hub.expose('files'), await hub.expose('db')];
  await hub.logIn();
  const connect = async ({ hostname }: { hostname: string }, claims: Record<string, unknown> = {}) =>
    (await hub.mcp(hostname, await hub.workos.mcpToken(hostname, claims), 'tools/list')).body;
  const grants = async () => (await hub.owner('GET', '/api/v1/oauth-grants')).body.items;
  return { ...hub, files, db, connect, grants };
}

test('lets apps of the owner in, each only to the MCP that it asks for', async (t) => {
  const { files, db, connect, grants, owner, events } = await setup(t);
  assert.equal((await connect(files)).code, 'client_not_approved', 'closed by default');
  const opened = await owner('PUT', PATH, { body: {} });
  assert.deepEqual([opened.status, opened.body.status, opened.body.mcpIds], [200, 'open', null]);

  // An app that already waits, and several requests at the same time.
  const answers = await Promise.all([connect(files), connect(files), connect(files)]);
  assert.ok(answers.every(({ result }) => result.tools.length === 2));
  const [grant] = await grants();
  assert.deepEqual([grant.status, grant.rememberApp], ['active', true]);
  assert.deepEqual(
    grant.access.map(({ mcpId }: { mcpId: string }) => mcpId),
    [files.id],
  );
  // Claude uses the same app for all MCPs, so a second MCP is added to the first one.
  assert.equal((await connect(db)).result.tools.length, 1);
  assert.equal((await connect(files)).result.tools.length, 2);
  assert.deepEqual((await owner('GET', PATH)).body.grantIds, [grant.id]);
  assert.ok(events.some(({ event, mcp }) => event === 'client_admitted' && mcp === 'db'));

  assert.equal((await owner('DELETE', PATH)).status, 204);
  assert.equal((await owner('GET', PATH)).body.code, 'approval_window_not_found');
  assert.equal((await connect(files, { client_id: 'later' })).code, 'client_not_approved');
});

test('keeps other users, other MCPs and blocked apps out', async (t) => {
  const { files, db, connect, grants, owner, workos } = await setup(t);
  await owner('PUT', PATH, { body: { mcpIds: [files.id] } });
  assert.equal((await connect(db)).code, 'client_not_approved');
  workos.state.users.push({ id: 'user_other', email: 'other@example.com', email_verified: true });
  assert.equal((await connect(files, { sub: 'user_other' })).code, 'client_not_approved');

  assert.ok((await connect(files)).result);
  const { id } = (await grants()).find(({ userId }: { userId: string }) => userId === 'user_owner');
  await owner('PATCH', `/api/v1/oauth-grants/${id}`, { body: { status: 'revoked' } });
  assert.equal((await connect(files)).code, 'access_denied', 'a blocked app stays blocked');
  const unknown = await owner('PUT', PATH, { body: { mcpIds: ['nothing'] } });
  assert.deepEqual([unknown.status, unknown.body.errors[0].field], [422, 'mcpIds']);
});

test('ends by itself after 10 minutes', async (t) => {
  const { files, connect, owner } = await setup(t);
  await owner('PUT', PATH, { body: {} });
  const start = Date.now();
  const clock = t.mock.method(Date, 'now', () => start + 10 * 60_000 + 1000);
  assert.equal((await connect(files)).code, 'client_not_approved');
  assert.equal((await owner('GET', PATH)).body.status, 'ended');
  clock.mock.mockImplementation(() => start + 9 * 60_000);
  assert.ok((await connect(files)).result);
});
