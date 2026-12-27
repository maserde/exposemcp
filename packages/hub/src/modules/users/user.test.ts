import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
type TestResponse = Awaited<ReturnType<TestHub['owner']>>;
type ExposedMcp = Awaited<ReturnType<TestHub['expose']>>;

interface UserFixture extends TestHub {
  files: ExposedMcp;
  db: ExposedMcp;
  person: TestHub['workos']['state']['user'];
  connect: (mcp: Pick<ExposedMcp, 'hostname'>, claims?: Record<string, unknown>) => Promise<any>;
  allow: (mcpIds: string[], email?: string) => Promise<TestResponse>;
  clients: () => Promise<any>;
}

const PATH = '/api/v1/users';
const CLIENTS = '/api/v1/clients';

async function setup(t: TestContext): Promise<UserFixture> {
  const hub = await startTestHub(t);
  await hub.connectRelay('home', [online('files', ['read', 'write']), online('db', ['query'])]);
  const [files, db] = [await hub.expose('files'), await hub.expose('db')];
  const person = { id: 'user_other', email: 'Other@Example.com', email_verified: true };
  hub.workos.state.users.push(person);
  const connect = async (
    { hostname }: Pick<ExposedMcp, 'hostname'>,
    claims: Record<string, unknown> = {},
  ): Promise<any> => {
    const token = await hub.workos.mcpToken(hostname, { sub: 'user_other', ...claims });
    return (await hub.mcp(hostname, token, 'tools/list')).body;
  };
  const allow = async (mcpIds: string[], email: string = 'other@example.com'): Promise<TestResponse> =>
    hub.owner('POST', PATH, { body: { email, mcpIds } });
  const clients = async (): Promise<any> => (await hub.owner('GET', CLIENTS)).body.items;
  return { ...hub, files, db, person, connect, allow, clients };
}

test('lets the clients of a user on the list in, only to the chosen MCPs', async (t) => {
  const { files, db, connect, allow, clients, owner, events, workos } = await setup(t);
  assert.equal((await connect(files)).code, 'client_not_approved');
  const created = await allow([files.id], 'OTHER@example.com');
  assert.deepEqual([created.status, created.body.email, created.body.mcpIds], [201, 'other@example.com', [files.id]]);
  assert.equal(created.headers.location, `${PATH}/${created.body.id}`);

  assert.equal((await connect(files)).result.tools.length, 2);
  assert.equal((await connect(db)).code, 'access_denied');
  assert.equal((await connect(db, { client_id: 'second' })).code, 'access_denied');
  assert.equal((await clients())[0].userEmail, 'other@example.com');
  assert.ok(events.some(({ event }) => event === 'client_admitted'));

  workos.state.users.push({ id: 'user_third', email: 'third@example.com', email_verified: true });
  assert.equal((await connect(files, { sub: 'user_third' })).code, 'client_not_approved');
  assert.equal((await connect(files, { sub: 'user_owner' })).code, 'client_not_approved', 'the owner has a switch');
  assert.equal((await owner('GET', PATH)).body.items.length, 1);
});

test('does not trust an email that is not verified', async (t) => {
  const { files, person, connect, allow } = await setup(t);
  await allow([files.id]);
  person.email_verified = false;
  assert.equal((await connect(files)).code, 'client_not_approved');
  person.email_verified = true;
  assert.ok((await connect(files)).result);
});

test('blocks all clients of a person who is removed', async (t) => {
  const { files, db, person, connect, allow, clients, owner, workos } = await setup(t);
  // The first client waits with an old email, and the owner approved another one by hand.
  person.email = 'old@example.com';
  await connect(db, { client_id: 'waiting' });
  await connect(db, { client_id: 'manual' });
  const manual = (await clients()).find(({ clientId }: { clientId: string }) => clientId === 'manual');
  await owner('PATCH', `${CLIENTS}/${manual.id}`, { body: { status: 'active', access: [{ mcpId: db.id }] } });
  person.email = 'Other@Example.com';
  workos.state.users.push({ id: 'user_third', email: 'third@example.com', email_verified: true });
  await connect(files, { sub: 'user_third' });

  const { id } = (await allow([files.id])).body;
  assert.ok((await connect(files)).result);
  assert.equal(
    (await connect(db, { client_id: 'manual' })).code,
    'access_denied',
    'listed access replaces manual grants',
  );
  assert.equal((await owner('DELETE', `${PATH}/${id}`)).status, 204);

  assert.equal((await connect(files)).code, 'access_denied');
  assert.equal((await connect(db, { client_id: 'manual' })).code, 'access_denied');
  assert.equal((await connect(files, { client_id: 'later' })).code, 'client_not_approved');
  const statuses = (await clients()).map(({ clientId, userId, status }: Record<string, string>) => [
    clientId,
    userId,
    status,
  ]);
  assert.deepEqual(statuses, [
    ['waiting', 'user_other', 'revoked'],
    ['manual', 'user_other', 'revoked'],
    ['client_claude', 'user_third', 'pending'],
    ['client_claude', 'user_other', 'revoked'],
    ['later', 'user_other', 'pending'],
  ]);
  await allow([files.id]);
  assert.equal((await connect(files)).code, 'access_denied', 'a blocked client stays blocked');
  assert.equal((await owner('DELETE', `${PATH}/${id}`)).status, 404);
});

test('takes an MCP away when it is no longer on the list', async (t) => {
  const { files, db, connect, allow, owner } = await setup(t);
  const { id } = (await allow([files.id, db.id])).body;
  assert.ok((await connect(files)).result);
  assert.ok((await connect(db)).result);
  const changed = await owner('PATCH', `${PATH}/${id}`, { body: { mcpIds: [db.id] } });
  assert.deepEqual([changed.status, changed.body.mcpIds], [200, [db.id]]);
  assert.equal((await connect(files)).code, 'access_denied');
  assert.equal((await connect(db)).result.tools.length, 1);
});

test('refuses the owner, unknown MCPs and wrong or double emails', async (t) => {
  const { files, allow } = await setup(t);
  const field = async (...input: Parameters<typeof allow>): Promise<any> =>
    (await allow(...input)).body.errors[0].field;
  assert.equal(await field([files.id], 'owner@example.com'), 'email');
  assert.equal(await field(['nothing']), 'mcpIds');
  assert.equal((await allow([])).status, 422);
  assert.equal((await allow([files.id], '*@example.com')).status, 422);
  assert.equal((await allow([files.id])).status, 201);
  assert.equal((await allow([files.id])).body.code, 'user_exists');
});

test('still answers at the old address of the clients', async (t) => {
  const { files, connect, clients, owner } = await setup(t);
  await connect(files);
  const [client] = await clients();
  assert.deepEqual((await owner('GET', '/api/v1/oauth-grants')).body.items, [client]);
  await owner('PATCH', `/api/v1/oauth-grants/${client.id}`, { body: { status: 'revoked' } });
  assert.equal((await clients())[0].status, 'revoked');
});
