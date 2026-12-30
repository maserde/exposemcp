import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { setTimeout as deadline } from 'node:timers/promises';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { readTestAudit } from '@exposemcp/hub/testing/read-test-audit.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';

type HubFixture = Awaited<ReturnType<typeof startTestHub>>;
interface InvitationFixture extends HubFixture {
  add: (email: string) => ReturnType<HubFixture['owner']>;
  invite: (id: string) => ReturnType<HubFixture['owner']>;
  mcpId: string;
}

/** Starts a Hub with one real Relay fixture and a direct MCP grant for new listed users. */
async function setup(t: TestContext): Promise<InvitationFixture> {
  const hub = await startTestHub(t);
  await hub.connectRelay('fixture', [online('reports', ['read'])]);
  const mcp = await hub.expose('reports');
  return {
    ...hub,
    mcpId: mcp.id,
    /** Creates a listed user through the owner API. */
    add: (email: string): ReturnType<HubFixture['owner']> =>
      hub.owner('POST', '/api/v1/users', { body: { email, mcpIds: [mcp.id] } }),
    /** Retries an invitation through the owner API. */
    invite: (id: string): ReturnType<HubFixture['owner']> => hub.owner('POST', `/api/v1/users/${id}/invitations`),
  };
}

test('sends an email-only invitation after creating a user, and the owner can retry without a fresh login', async (t) => {
  const { add, invite, owner, visitor, logIn, url, workos, events, paths } = await setup(t);
  const created = await add('Reader@example.com');
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.invitation, { status: 'sent', reason: null });
  assert.deepEqual(
    workos.state.requests.filter(({ path }) => path === 'POST /user_management/invitations'),
    [{ path: 'POST /user_management/invitations', body: { email: 'reader@example.com' } }],
  );
  const { id } = created.body;
  assert.equal(typeof id, 'string');
  assert.equal(created.headers.location, `/api/v1/users/${id}`);
  const flow = events.filter(({ event }) =>
    ['user_created', 'workos_invitation_started', 'workos_invitation_sent'].includes(event),
  );
  assert.deepEqual(
    flow.map(({ event }) => event),
    ['user_created', 'workos_invitation_started', 'workos_invitation_sent'],
  );
  assert.equal(typeof flow[0]?.requestId, 'string');
  assert.ok(flow.every(({ requestId }) => requestId === flow[0]?.requestId));

  workos.state.pageSize = 1;
  workos.state.invitations.unshift({
    id: 'invitation_org',
    email: 'reader@example.com',
    state: 'pending',
    organization_id: 'org_fixture',
  });
  workos.state.authTime = Math.floor(Date.now() / 1000) - 3600;
  const session = await logIn();
  const cookie = session.cookies
    .filter(({ value }) => value)
    .map(({ name, value }) => `${name}=${encodeURIComponent(value)}`)
    .join('; ');
  const retried = await visitor('POST', `/api/v1/users/${id}/invitations`, { headers: { cookie, origin: url } });
  assert.deepEqual([retried.status, retried.body], [200, { status: 'sent', reason: null }]);
  await waitFor(async () =>
    (await readTestAudit(paths.logs)).some(
      ({ event, actor, resourceId, details }) =>
        event === 'owner_change' &&
        actor === 'owner' &&
        resourceId === id &&
        JSON.stringify(details) === JSON.stringify({ method: 'POST', route: '/api/v1/users/:userId/invitations' }),
    ),
  );
  const posts = workos.state.requests.filter(({ path }) => path.startsWith('POST /user_management/invitations'));
  assert.deepEqual(posts.at(-1), { path: 'POST /user_management/invitations/invitation_1/resend', body: {} });
  assert.equal(posts.length, 2);
  assert.equal(workos.state.requests.filter(({ path }) => path === 'GET /user_management/invitations').length, 3);

  workos.state.invitations.find(({ id }) => id === 'invitation_1')!.state = 'expired';
  assert.deepEqual((await invite(id)).body, { status: 'sent', reason: null });
  assert.deepEqual(
    workos.state.requests.filter(({ path }) => path.startsWith('POST /user_management/invitations')).at(-1),
    { path: 'POST /user_management/invitations', body: { email: 'reader@example.com' } },
  );
  const openapi = (await owner('GET', '/api/v1/openapi.json')).body;
  assert.ok(openapi.paths['/api/v1/users/{userId}/invitations'].post.responses['200']);
  assert.ok(
    openapi.paths['/api/v1/users'].post.responses['201'].content['application/json'].schema.properties.invitation,
  );
});

test('a pending WorkOS invitation does not block another Hub database read', async (t) => {
  const { add, invite, owner, workos } = await setup(t);
  const created = await add('reader@example.com');
  assert.equal(created.status, 201);
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  workos.state.beforeSendInvitation = async (): Promise<void> => {
    waiting.resolve();
    await release.promise;
  };
  const retry = invite(created.body.id);
  const abort = new AbortController();
  const timeout = deadline(2000, undefined, { signal: abort.signal }).then(() =>
    assert.fail('The user list did not finish while WorkOS was waiting.'),
  );
  let read: ReturnType<typeof owner> | undefined;
  try {
    await Promise.race([
      waiting.promise,
      retry.then(() => assert.fail('The invitation finished without reaching the WorkOS gate.')),
      timeout,
    ]);
    read = owner('GET', '/api/v1/users');
    const response = await Promise.race([read, timeout]);
    assert.equal(response.status, 200);
    assert.equal(response.body.items[0]?.email, 'reader@example.com');
  } finally {
    release.resolve();
    abort.abort();
    await Promise.all([retry, read]);
  }
  assert.deepEqual((await retry).body, { status: 'sent', reason: null });
});

test('provider refusal never rolls back a user and retry returns a safe provider reason', async (t) => {
  const { add, invite, owner, mcpId, workos, events } = await setup(t);
  workos.state.invitationRefusals.set('reader@example.com', 'An account already exists for reader@example.com.');
  const created = await add('reader@example.com');
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.invitation, { status: 'failed', reason: 'An account already exists for [Redacted].' });
  const saved = await owner('GET', `/api/v1/users/${created.body.id}`);
  assert.deepEqual([saved.status, saved.body.mcpIds], [200, [mcpId]]);
  const refused = await invite(created.body.id);
  assert.deepEqual(
    [refused.status, refused.body.code, refused.body.detail],
    [422, 'invitation_refused', 'An account already exists for [Redacted].'],
  );
  const log = events.find(
    ({ event, requestId }) => event === 'workos_invitation_failed' && requestId === refused.body.requestId,
  );
  assert.equal(log?.error.code, 'user_already_exists');
  assert.equal(log?.error.requestID, 'request_invitation_refused');
});

test('transport failure preserves listed MCP access, logs its cause, and retry can recover', async (t) => {
  const { add, invite, mcpId, workos, mcp, logIn, visitor, events, tokens } = await setup(t);
  workos.state.dropInvitationConnection = true;

  const created = await add('reader@example.com');

  assert.equal(created.status, 201);
  assert.deepEqual(created.body.invitation, {
    status: 'failed',
    reason: 'WorkOS cannot be reached at the moment. Try again later.',
  });
  assert.deepEqual(created.body.mcpIds, [mcpId]);
  const refused = await invite(created.body.id);
  assert.deepEqual([refused.status, refused.body.code], [503, 'integration_unavailable']);
  const log = events.find(
    ({ event, requestId }) => event === 'workos_invitation_failed' && requestId === refused.body.requestId,
  );
  assert.equal(log?.error.causeCode, 'UND_ERR_SOCKET');
  workos.state.dropInvitationConnection = false;
  assert.deepEqual((await invite(created.body.id)).body, { status: 'sent', reason: null });
  workos.state.user = { id: 'user_reader', email: 'reader@example.com', email_verified: true };
  workos.state.authTime = Math.floor(Date.now() / 1000);
  const signedIn = await logIn();
  assert.equal(signedIn.status, 302);
  const cookie = signedIn.cookies
    .filter(({ value }) => value)
    .map(({ name, value }) => `${name}=${encodeURIComponent(value)}`)
    .join('; ');

  assert.equal((await visitor('GET', '/api/v1/session', { headers: { cookie } })).body.role, 'user');

  const token = await tokens.issue('mcp-reports.example.com', { sub: 'user_reader' });
  assert.equal((await mcp('mcp-reports.example.com', token, 'tools/list')).status, 200);
});

test('retry refuses an unknown or linked user without contacting WorkOS', async (t) => {
  const { add, invite, paths, workos } = await setup(t);
  const created = await add('reader@example.com');
  assert.equal(created.status, 201);

  const db = openDatabase(paths.database);
  t.after(() => db.destroy());
  await db.updateTable('users').set({ login_user_id: 'user_reader' }).where('id', '=', created.body.id).execute();
  const before = workos.state.requests.length;

  const unknown = await invite('usr_missing');
  const linked = await invite(created.body.id);

  assert.deepEqual([unknown.status, unknown.body.code], [404, 'user_not_found']);
  assert.deepEqual(
    [linked.status, linked.body.code, linked.body.detail],
    [409, 'invitation_not_needed', 'This user is already linked to a login account and does not need an invitation.'],
  );
  assert.equal(workos.state.requests.length, before);
});

test('missing WorkOS settings do not prevent saving a listed user', async (t) => {
  const { add, invite, owner, workos } = await setup(t);
  assert.equal((await owner('DELETE', '/api/v1/integrations/workos')).status, 204);
  const created = await add('reader@example.com');
  const reason = 'WorkOS is not set up yet. Run "hub setup" in the Hub container.';
  assert.deepEqual([created.status, created.body.invitation], [201, { status: 'failed', reason }]);
  const retry = await invite(created.body.id);
  assert.deepEqual([retry.status, retry.body.code, retry.body.detail], [503, 'setup_needed', reason]);
  assert.equal(
    workos.state.requests.some(({ path }) => path.includes('/invitations')),
    false,
  );
});
