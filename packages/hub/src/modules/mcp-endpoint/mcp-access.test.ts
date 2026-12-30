import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { createMigrator, migrateToLatest } from '@exposemcp/hub/db/migrate.ts';
import { Browser } from '@exposemcp/hub/testing/oauth-browser.ts';
import {
  type ExposedMcp,
  startAccessHub,
  type TestResponse,
  toolNames,
} from '@exposemcp/hub/testing/start-access-hub.ts';

test('an API key works only for its MCP, and only for its tools', async (t) => {
  const { files, db, createKey, toolId, mcp, readLogs } = await startAccessHub(t);
  const created = await createKey([{ mcpId: files.id, toolIds: [await toolId(files.id, 'read')] }]);
  assert.equal(created.status, 201);
  assert.equal(created.headers.location, `/api/v1/api-keys/${created.body.id}`);
  const { key } = created.body;
  assert.deepEqual(toolNames(await mcp(files.hostname, key, 'tools/list')), ['read']);
  assert.match(JSON.stringify((await mcp(files.hostname, key, 'tools/call', { name: 'read' })).body), /ran read/);

  const blocked = (await mcp(files.hostname, key, 'tools/call', { name: 'write' })).body.error;
  const unknown = (await mcp(files.hostname, key, 'tools/call', { name: 'nothing' })).body.error;
  assert.equal(blocked.code, unknown.code);
  const neutral = (error: Pick<Error, 'message'>): string =>
    error.message.replace(/"(write|nothing)"/, 'X').replace(/requestId [\w-]+/, '');
  assert.equal(neutral(blocked), neutral(unknown), 'a blocked tool looks like an unknown one');

  const other = await mcp(db.hostname, key, 'tools/list');
  assert.deepEqual([other.status, other.body.code], [403, 'access_denied']);
  const audit = (await readLogs('audit')).filter(({ event }) => event === 'tool_called');
  assert.deepEqual(
    audit.map(({ tool, result }) => [tool, result]),
    [
      ['read', 'success'],
      ['write', 'denied'],
      ['nothing', 'denied'],
    ],
  );
  assert.deepEqual([audit[0].credentialName, audit[0].clientId, audit[0].mcp], ['script', null, 'files']);
});

test('owner consent admits the client and the token works for one MCP only', async (t) => {
  const { files, db, mcp, owner, tokens } = await startAccessHub(t);
  const token = await tokens.issue(files.hostname);

  const responses = await Promise.all([1, 2, 3].map(() => mcp(files.hostname, token, 'tools/list')));

  assert.ok(responses.every(({ status }) => status === 200));
  assert.deepEqual((await owner('GET', '/api/v1/clients?status=pending')).body.items, []);
  const { items } = (await owner('GET', '/api/v1/clients?status=active')).body;
  assert.equal(items.length, 1);
  const [client] = items;
  assert.deepEqual(
    [client.name, client.userEmail, client.redirectUris, client.requestedMcpId],
    ['Claude', 'Owner@example.com', ['https://claude.ai/callback'], files.id],
  );
  const approve = { status: 'active', access: [{ mcpId: files.id }, { mcpId: db.id }] };
  await owner('PATCH', `/api/v1/clients/${client.id}`, { body: approve });

  assert.deepEqual(toolNames(await mcp(files.hostname, token, 'tools/list')), ['read', 'write']);

  assert.equal((await mcp(db.hostname, token, 'tools/list')).status, 401, 'the token is for another MCP');
  assert.equal((await mcp(db.hostname, await tokens.issue(db.hostname), 'tools/list')).status, 200);
  await owner('PATCH', `/api/v1/clients/${client.id}`, { body: { status: 'revoked' } });
  assert.equal((await mcp(files.hostname, token, 'tools/list')).body.code, 'access_denied');
});

test('a remembered app keeps its access when it registers again, and other apps do not get it', async (t) => {
  const { files, db, mcp, owner, tokens, events } = await startAccessHub(t);
  const google = ['https://oauth.example.com/r/1', 'https://oauth.example.com/a/1'];
  const register = (id: string, redirectUris: string[]): void => {
    tokens.clients.set(id, { name: 'Google', redirectUris });
  };

  const list = async (id: string, { hostname }: ExposedMcp = files): Promise<TestResponse> =>
    mcp(hostname, await tokens.issue(hostname, { client_id: id }), 'tools/list');

  register('first', google);
  await list('first');

  const [client] = (await owner('GET', '/api/v1/clients')).body.items;
  const change = (body: object): Promise<TestResponse> => owner('PATCH', `/api/v1/clients/${client.id}`, { body });
  assert.equal(client.rememberApp, true);
  const unchanged = await change({ rememberApp: false });
  assert.equal(unchanged.status, 200);
  assert.deepEqual(unchanged.body, client);

  register('second', google);
  assert.equal((await list('second')).status, 200);
  const registrations = (await owner('GET', '/api/v1/clients')).body.items;
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].id, client.id);
  assert.ok(events.some(({ event, clientId }) => event === 'client_recognized' && clientId === 'second'));

  assert.equal((await change({ rememberApp: true })).body.rememberApp, true);
  register('third', google.toReversed());
  assert.deepEqual(toolNames(await list('third')), ['read', 'write']);
  assert.deepEqual(toolNames(await list('first')), ['read', 'write'], 'both registrations work at the same time');
  assert.deepEqual(toolNames(await list('third', db)), ['query']);
  assert.ok(events.some(({ event, clientId }) => event === 'client_recognized' && clientId === 'third'));

  register('more', [...google, 'https://evil.example.com/']);
  register('less', google.slice(1));
  for (const id of ['more', 'less', 'unknown']) {
    assert.equal((await list(id)).status, 200, id);
    assert.equal(
      events.some((entry) => entry.event === 'client_recognized' && entry.clientId === id),
      false,
    );
  }

  assert.equal((await owner('GET', '/api/v1/clients')).body.items.length, 4);
  const originals = await Promise.all(
    ['first', 'third'].map((client_id) => tokens.issue(files.hostname, { client_id })),
  );
  await change({ status: 'revoked' });
  for (const token of originals) {
    assert.equal((await mcp(files.hostname, token, 'tools/list')).body.code, 'access_denied');
  }
});

for (const unblock of [false, true]) {
  const title = unblock
    ? 'unblocking with rememberApp false keeps limits on the next registration'
    : 'a limited client keeps its tools when the same app registers again';

  test(title, async (t) => {
    const hub = await startAccessHub(t);
    const { files, tokens, owner } = hub;
    await tokens.issue(files.hostname);
    const [client] = (await owner('GET', '/api/v1/clients')).body.items;
    const path = `/api/v1/clients/${client.id}`;
    const read = await hub.toolId(files.id, 'read');
    const access = [{ mcpId: files.id, toolIds: [read], includeFutureTools: false }];
    assert.equal((await owner('PATCH', path, { body: { access } })).status, 200);

    if (unblock) {
      assert.equal((await owner('PATCH', path, { body: { status: 'revoked' } })).status, 200);
      const body = { status: 'active', rememberApp: false };
      const restored = await owner('PATCH', path, { body });

      assert.equal(restored.status, 200);
      assert.equal(restored.body.rememberApp, true);
    }

    const browser = new Browser(hub);
    await browser.register('https://claude.ai/callback', 'Renamed');
    const result = await browser.exchange(await browser.login());
    const response = await hub.mcp(files.hostname, result.access_token, 'tools/list');

    assert.notEqual(browser.client, client.clientId);
    assert.deepEqual(toolNames(response), ['read']);
    const clients = (await owner('GET', '/api/v1/clients')).body.items;
    assert.equal(clients.length, 1);
    assert.equal(clients[0].id, client.id);
    assert.deepEqual(clients[0].access, access);
  });
}

/** Seeds conflicting historical registrations for one public redirect and a newer unrelated account. */
async function matchingClients(t: TestContext): Promise<Awaited<ReturnType<typeof startAccessHub>>> {
  const hub = await startAccessHub(t);
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());
  const stamp = '2025-01-01T00:00:00.000Z';
  const common = {
    type: 'oauth_grant',
    name: 'Previous registration',
    user_id: 'user_owner',
    redirect_uris: JSON.stringify(['https://app.example.com/callback']),
    created_at: stamp,
    updated_at: stamp,
  } as const;

  await database
    .insertInto('credentials')
    .values([
      { ...common, id: 'crd_a', client_id: 'first', status: 'active' },
      { ...common, id: 'crd_b', client_id: 'second', status: 'revoked' },
      {
        ...common,
        id: 'crd_other',
        client_id: 'other',
        user_id: 'other',
        status: 'revoked',
        updated_at: '2099-01-01T00:00:00.000Z',
      },
    ])
    .execute();

  return hub;
}

test('matching registrations with equal timestamps use the lowest ID within the same account', async (t) => {
  const hub = await matchingClients(t);
  const browser = new Browser(hub);
  await browser.register();

  const result = await browser.exchange(await browser.login());

  assert.equal(result.status, 200);
  assert.ok(hub.events.some(({ event, credentialId }) => event === 'client_recognized' && credentialId === 'crd_a'));
});

test('the newest block or unblock decides between matching clients even after a flag-only PATCH', async (t) => {
  const hub = await matchingClients(t);
  const first = '/api/v1/clients/crd_a';
  const second = '/api/v1/clients/crd_b';
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  assert.equal((await hub.owner('PATCH', second, { body: { status: 'active' } })).status, 200);
  t.mock.timers.tick(1000);
  assert.equal((await hub.owner('PATCH', second, { body: { status: 'revoked' } })).status, 200);
  t.mock.timers.tick(1000);
  assert.equal((await hub.owner('PATCH', first, { body: { rememberApp: false } })).status, 200);

  const blocked = new Browser(hub);
  await blocked.register();
  const refused = await blocked.decide(await blocked.login());

  assert.equal(refused.status, 403);
  assert.match(await refused.text(), /client is blocked/);
  assert.ok(hub.events.some(({ event, credentialId }) => event === 'client_recognized' && credentialId === 'crd_b'));

  assert.equal((await hub.owner('PATCH', first, { body: { status: 'revoked' } })).status, 200);
  t.mock.timers.tick(1000);
  const body = { status: 'active', rememberApp: false };
  assert.equal((await hub.owner('PATCH', first, { body })).status, 200);
  const unblocked = new Browser(hub);
  await unblocked.register();
  const result = await unblocked.exchange(await unblocked.login());

  assert.equal(result.status, 200);
  assert.ok(hub.events.some(({ event, credentialId }) => event === 'client_recognized' && credentialId === 'crd_a'));
  assert.equal((await hub.owner('GET', '/api/v1/clients')).body.items.length, 3);
});

test('012 preserves a remembered approval and first use reconnects a fresh Hub registration', async (t) => {
  const fixture = await startAccessHub(t);
  const { files, mcp, owner, tokens, paths } = fixture;
  const previous = await tokens.issue(files.hostname);

  assert.equal((await mcp(files.hostname, previous, 'tools/list')).status, 200);
  const [client] = (await owner('GET', '/api/v1/clients')).body.items;
  const path = `/api/v1/clients/${client.id}`;
  const approval = { status: 'active', rememberApp: true, access: [{ mcpId: files.id }] };

  assert.equal((await owner('PATCH', path, { body: approval })).status, 200);
  assert.equal((await mcp(files.hostname, previous, 'tools/list')).status, 200);

  const db = openDatabase(paths.database);
  try {
    assert.equal((await createMigrator(db).migrateTo('011_oauth')).error, undefined);
    await migrateToLatest(db);
  } finally {
    await db.destroy();
  }

  const migrated = (await owner('GET', path)).body;
  assert.ok(migrated.disconnectedAt && migrated.disconnectedAt >= migrated.lastUsedAt);
  assert.equal((await mcp(files.hostname, previous, 'tools/list')).status, 401);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 1500 });
  const browser = new Browser(fixture);
  assert.equal((await browser.register('https://claude.ai/callback', 'Renamed')).status, 201);
  assert.notEqual(browser.client, client.clientId);

  const issued = await browser.exchange(await browser.login());
  assert.deepEqual(toolNames(await mcp(files.hostname, issued.access_token, 'tools/list')), ['read', 'write']);

  const current = (await owner('GET', path)).body;
  assert.equal(current.disconnectedAt, migrated.disconnectedAt);
  assert.ok(current.lastUsedAt > current.disconnectedAt);
  assert.equal((await owner('GET', '/api/v1/clients')).body.items.length, 1);
  assert.equal((await mcp(files.hostname, previous, 'tools/list')).status, 401);
});

/** Verifies one safe, request-scoped diagnostic per rejected bearer. */
function assertRefusal(
  events: Awaited<ReturnType<typeof startAccessHub>>['events'],
  response: TestResponse,
  expectedCode: string,
  token: string,
): void {
  assert.equal(response.status, 401);
  assert.equal(typeof response.body.requestId, 'string');

  const matching = events.filter(
    ({ event, requestId }) => event === 'token_refused' && requestId === response.body.requestId,
  );
  assert.equal(matching.length, 1);
  assert.equal(matching[0]?.level, 30);
  assert.equal(matching[0]?.code, expectedCode);
  assert.equal(JSON.stringify(events).includes(token), false);
}

for (const missing of ['login', 'client']) {
  test(`a missing ${missing} refuses a signed Hub token without changing the admitted credential`, async (t) => {
    const { files, mcp, tokens, owner, hub, paths, events } = await startAccessHub(t);
    const token = await tokens.issue(files.hostname);
    const before = (await owner('GET', '/api/v1/clients')).body.items;
    assert.equal(before.length, 1);

    if (missing === 'login') {
      const db = openDatabase(paths.database);
      try {
        await db.deleteFrom('oauth_logins').where('client_id', '=', 'client_claude').execute();
      } finally {
        await db.destroy();
      }
    } else {
      await hub.oauth.options.records.adapter('Client').destroy('client_claude');
    }

    const response = await mcp(files.hostname, token, 'tools/list');

    assertRefusal(events, response, missing === 'login' ? 'no_live_grant' : 'no_client', token);
    assert.deepEqual((await owner('GET', '/api/v1/clients')).body.items, before);
  });
}

test('refuses every token that is not valid, and tells the client where to log in', async (t) => {
  const { files, db, mcp, workos, events, tokens } = await startAccessHub(t);
  const { hostname } = files;
  const access = await tokens.issue(hostname);
  assertRefusal(events, await mcp(db.hostname, access, 'tools/list'), 'wrong_audience', access);

  const [head, , signature] = access.split('.');
  const [, otherBody] = (await tokens.issue(hostname, { client_id: 'other' })).split('.');
  const claims = { aud: `https://${hostname}/mcp`, sub: 'user_owner', client_id: 'client_claude' };
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 601_000 });
  const bad = {
    none: null,
    'unknown key': `mcpk_${'x'.repeat(43)}`,
    text: 'nonsense',
    expired: access,
    WorkOS: await workos.sign(claims, 300),
    'changed content': [head, otherBody, signature].join('.'),
    'other issuer': await workos.sign({ ...claims, iss: 'https://evil.example.com' }, 300),
    'login token of the Hub': await workos.sign({ sub: 'user_owner', client_id: 'client_claude' }, 300),
    'AI agent': await workos.sign({ ...claims, sub_profile: 'ai_agent' }, 300),
    'without client': await workos.sign({ ...claims, client_id: undefined }, 300),
  };

  for (const [name, token] of Object.entries(bad)) {
    const response = await mcp(hostname, token, 'tools/list');
    assert.equal(response.status, 401, name);
    if (name === 'expired' || name === 'changed content') {
      assert.ok(token);
      assertRefusal(events, response, name === 'expired' ? 'expired' : 'bad_signature', token);
    }

    assert.match(
      String(response.headers['www-authenticate']),
      /resource_metadata="https:\/\/mcp-files\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"/,
    );
  }
});

test('a first MCP request needs no WorkOS connection or remote profile', async (t) => {
  const { files, mcp, workos, events, tokens } = await startAccessHub(t);
  const token = await tokens.issue(files.hostname);
  const before = workos.state.requests.length;
  workos.state.online = false;

  const response = await mcp(files.hostname, token, 'tools/list');

  assert.equal(response.status, 200);
  assert.deepEqual(toolNames(response), ['read', 'write']);
  assert.equal(workos.state.requests.length, before);
  assert.equal(
    events.some(({ event }) => event === 'workos_failed'),
    false,
  );
});

test('each hostname offers only what belongs to it', async (t) => {
  const { files, visitor, mcp, owner, createKey, workos, url, tokens } = await startAccessHub(t);
  const token = await tokens.issue(files.hostname);
  const before = workos.state.requests.length;
  const on = (host: string, path: string): Promise<TestResponse> => visitor('GET', path, { headers: { host } });

  const metadata = await on(files.hostname, '/.well-known/oauth-protected-resource/mcp');

  assert.equal(metadata.body.resource, 'https://mcp-files.example.com/mcp');
  assert.deepEqual(metadata.body.authorization_servers, [url]);
  assert.deepEqual(metadata.body.scopes_supported, ['openid', 'profile', 'email', 'offline_access', 'mcp']);
  assert.deepEqual((await on(files.hostname, '/.well-known/oauth-protected-resource')).body, metadata.body);

  const discovery = '/.well-known/oauth-authorization-server';
  const server = await on(new URL(url).host, discovery);
  assert.equal(server.body.issuer, url);
  for (const path of [discovery, `${discovery}/mcp`]) {
    assert.deepEqual((await on(files.hostname, path)).body, server.body);
  }

  assert.equal(workos.state.requests.length, before);

  for (const path of ['/auth/login', '/api/v1/session', '/api/v1/relays']) {
    assert.equal((await on(files.hostname, path)).status, 404, path);
  }
  assert.equal((await mcp('127.0.0.1', null, 'tools/list')).status, 404, 'the Hub is not an MCP');

  const { key } = (await createKey([{ mcpId: files.id }])).body;
  await owner('PATCH', `/api/v1/mcps/${files.id}`, { body: { exposed: false } });
  const [hidden, unknown] = [await mcp(files.hostname, key, 'tools/list'), await mcp('no.example.com', key, 'x')];
  assert.deepEqual([hidden.status, hidden.body.detail], [404, unknown.body.detail]);
  assert.equal((await on(files.hostname, '/.well-known/oauth-protected-resource')).status, 404);
  assert.equal((await mcp(files.hostname, token, 'tools/list')).status, 404);
});

test('writes inputs only when it is turned on, and encrypted', async (t) => {
  const { files, mcp, owner, createKey, readLogs } = await startAccessHub(t);
  const { key } = (await createKey([{ mcpId: files.id }])).body;
  const call = (path: string): Promise<TestResponse> =>
    mcp(files.hostname, key, 'tools/call', { name: 'read', arguments: { path } });
  await call('/first');
  assert.deepEqual(await readLogs('audit-inputs'), []);
  await owner('PATCH', `/api/v1/mcps/${files.id}`, { body: { logInputs: true } });
  await call('/second');
  const inputs = await readLogs('audit-inputs');
  assert.equal(inputs.length, 1);
  assert.ok(!JSON.stringify(inputs).includes('/second'));
  const changes = (await readLogs('audit')).filter(({ event }) => event === 'owner_change');
  const last = changes.at(-1);
  assert.deepEqual([last.actor, last.resourceId, last.details.method], ['local_cli', files.id, 'PATCH']);
  assert.equal(typeof last.requestId, 'string');
});

/** Verifies that signed tokens with malformed identity claims are rejected and logged without token material. */
test('refuses malformed WorkOS identity claims without logging the token', async (t: TestContext): Promise<void> => {
  const { files, mcp, workos, events } = await startAccessHub(t);
  for (const claims of [{ sub: '' }, { client_id: '' }, { client_id: 42 }, { client_id: null }]) {
    const token = await workos.sign({ aud: `https://${files.hostname}/mcp`, ...claims }, 300);
    const offset = events.length;

    const response = await mcp(files.hostname, token, 'tools/list');

    assert.equal(response.status, 401);
    const entries = events.slice(offset);
    assert.ok(
      entries.some(
        ({ event, msg, message, requestId }) =>
          event === 'token_refused' &&
          typeof requestId === 'string' &&
          (msg ?? message) === 'Refused an invalid MCP access token',
      ),
    );
    assert.equal(JSON.stringify(entries).includes(token), false, 'logs must not contain the signed token');
  }
});
