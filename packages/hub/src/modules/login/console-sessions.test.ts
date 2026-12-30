import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { snapshotDatabase } from '@exposemcp/hub/db/backup-database.ts';
import { type ConsoleSessionTable, openDatabase } from '@exposemcp/hub/db/database.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { createHub } from '@exposemcp/hub/hub.ts';
import { exportHub, restoreHub } from '@exposemcp/hub/setup/hub-backup.ts';
import { startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import pino from 'pino';
import { ConsoleSessionRepository } from './console-session-repository.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;

type Response = Awaited<ReturnType<TestHub['visitor']>>;

/** Selects the signed browser credential without forwarding the cleared attempt cookie. */
function sessionCookie(response: Response): string {
  const session = response.cookies.find(({ name }) => name === '__Host-hub_session');
  assert.ok(session?.value);
  assert.equal(session.maxAge, undefined);
  assert.equal(session.expires, undefined);

  return `${session.name}=${encodeURIComponent(session.value)}`;
}

/** Reads a session with no credentials other than the supplied cookie. */
function readSession(hub: TestHub, cookie: string): Promise<Response> {
  return hub.visitor('GET', '/api/v1/session', { headers: { cookie } });
}

/** Moves the login check to the ten-minute boundary, independently of authentication time. */
async function checkDue(hub: TestHub): Promise<void> {
  const db = openDatabase(hub.paths.database);
  try {
    await db
      .updateTable('console_sessions')
      .set({ checked_at: new Date(Date.now() - 600_000).toISOString() })
      .execute();
  } finally {
    await db.destroy();
  }
}

/** Reads the test rows after closing all writes for the request. */
async function rows(hub: TestHub): Promise<ConsoleSessionTable[]> {
  const db = openDatabase(hub.paths.database);
  try {
    return await db.selectFrom('console_sessions').selectAll().execute();
  } finally {
    await db.destroy();
  }
}

/** Collects provider calls in the order the fake received them. */
function submittedTokens(hub: TestHub): unknown[] {
  return hub.workos.state.requests
    .filter(({ body }) => body.grant_type === 'refresh_token')
    .map(({ body }) => body.refresh_token);
}

/** Verifies a saved cookie against a fresh Hub instance without running setup again. */
async function afterRestart(hub: TestHub, cookie: string): Promise<number> {
  const restarted = await createHub({
    paths: hub.paths,
    logger: pino({ level: 'silent' }),
    workosApi: hub.workos.api,
  });

  try {
    const response = await restarted.publicServer.inject({
      method: 'GET',
      url: '/api/v1/session',
      headers: { host: new URL(hub.url).host, cookie },
    });

    return response.statusCode;
  } finally {
    await restarted.close();
  }
}

test('anonymous requests and old or invented cookies never create a session', async (t) => {
  const hub = await startTestHub(t);

  for (const cookie of ['', '__Host-hub_session=Fe26.2*old*data*signature', '__Host-hub_session=invented']) {
    const response = await readSession(hub, cookie);
    assert.deepEqual([response.status, response.body.code], [401, 'unauthenticated']);
  }

  await hub.visitor('GET', '/auth/login');
  assert.deepEqual(await rows(hub), []);
});

test('an unavailable code exchange returns 503 without creating a session', async (t) => {
  const hub = await startTestHub(t);
  t.mock.method(hub.hub.oauth.options.login, 'finishLogin', async () => {
    throw new HttpProblem(503, 'integration_unavailable', 'Unavailable');
  });

  const response = await hub.logIn();

  assert.deepEqual([response.status, response.body.code], [503, 'integration_unavailable']);
  assert.deepEqual(await rows(hub), []);
});

test('signing in again replaces the identifier and deletes the previous row', async (t) => {
  const hub = await startTestHub(t);
  const first = sessionCookie(await hub.logIn());
  const previous = await rows(hub);

  const start = await hub.visitor('GET', '/auth/login', { headers: { cookie: first } });
  const state = new URL(String(start.headers.location)).searchParams.get('state');
  const attempt = start.cookies.find(({ name }) => name === '__Host-hub_login');
  assert.ok(attempt);
  const cookie = `${first}; ${attempt.name}=${encodeURIComponent(attempt.value)}`;

  const callback = await hub.visitor('GET', `/auth/callback?code=good&state=${state}`, { headers: { cookie } });
  const second = sessionCookie(callback);

  assert.notEqual(second, first);
  const current = await rows(hub);
  assert.equal(current.length, 1);
  assert.notEqual(current[0]?.id_hash, previous[0]?.id_hash);

  assert.equal((await readSession(hub, first)).status, 401);
  assert.equal((await readSession(hub, second)).status, 200);
});

test('ordinary reads neither refresh nor rewrite the session', async (t) => {
  const hub = await startTestHub(t);
  const cookie = sessionCookie(await hub.logIn());
  const before = await rows(hub);

  const response = await readSession(hub, cookie);

  assert.equal(response.status, 200);
  assert.deepEqual(response.cookies, []);
  assert.deepEqual(await rows(hub), before);
  assert.deepEqual(submittedTokens(hub), []);
});

test('ten simultaneous requests share one check and the next check uses the newest token', async (t) => {
  const hub = await startTestHub(t);
  const cookie = sessionCookie(await hub.logIn());
  hub.workos.state.refresh = { refreshToken: 'rotated-token' };
  await checkDue(hub);

  const responses = await Promise.all(Array.from({ length: 10 }, () => readSession(hub, cookie)));

  for (const response of responses) {
    assert.equal(response.status, 200);
  }

  assert.deepEqual(submittedTokens(hub), ['refresh_1']);
  assert.equal((await readSession(hub, cookie)).status, 200);
  assert.deepEqual(submittedTokens(hub), ['refresh_1']);

  await checkDue(hub);
  assert.equal((await readSession(hub, cookie)).status, 200);
  assert.deepEqual(submittedTokens(hub), ['refresh_1', 'rotated-token']);
});

test('a refused check deletes the session immediately', async (t) => {
  const hub = await startTestHub(t);
  const cookie = sessionCookie(await hub.logIn());
  hub.workos.state.refresh = { status: 400, error: 'invalid_grant' };
  await checkDue(hub);

  assert.equal((await readSession(hub, cookie)).status, 401);
  assert.deepEqual(await rows(hub), []);
  assert.equal((await readSession(hub, cookie)).status, 401);
  assert.deepEqual(submittedTokens(hub), ['refresh_1']);
});

test('a provider outage keeps the login unchanged for the next request', async (t) => {
  const hub = await startTestHub(t);
  const cookie = sessionCookie(await hub.logIn());
  await checkDue(hub);
  const before = await rows(hub);
  hub.workos.state.refresh = { status: 400, error: 'invalid_client' };

  const response = await readSession(hub, cookie);

  assert.deepEqual([response.status, response.body.code], [503, 'integration_unavailable']);
  assert.deepEqual(await rows(hub), before);

  hub.workos.state.refresh = { refreshToken: 'recovered' };
  assert.equal((await readSession(hub, cookie)).status, 200);
  assert.deepEqual(submittedTokens(hub), ['refresh_1', 'refresh_1']);
});

test('logging out of one browser leaves the second browser signed in', async (t) => {
  const hub = await startTestHub(t);
  const first = sessionCookie(await hub.logIn());
  const second = sessionCookie(await hub.logIn());
  assert.equal((await rows(hub)).length, 2);

  const response = await hub.visitor('DELETE', '/api/v1/session', { headers: { cookie: first, origin: hub.url } });

  assert.equal(response.status, 200);
  assert.equal(new URL(response.body.logoutUrl).searchParams.get('session_id'), 'session_1');
  assert.equal((await rows(hub)).length, 1);
  assert.equal((await readSession(hub, first)).status, 401);
  assert.equal((await readSession(hub, second)).status, 200);
});

test('logout deletes locally before a failed provider redirect even when a check is due', async (t) => {
  const hub = await startTestHub(t);
  const cookie = sessionCookie(await hub.logIn());
  await checkDue(hub);
  hub.workos.state.refresh = 'offline';
  let remaining: number | undefined;
  t.mock.method(hub.hub.oauth.options.login, 'logoutUrl', async () => {
    remaining = (await rows(hub)).length;
    throw new Error('offline session_1');
  });

  const response = await hub.visitor('DELETE', '/api/v1/session', { headers: { cookie, origin: hub.url } });

  assert.equal(remaining, 0);
  assert.deepEqual(response.body, { logoutUrl: hub.url });
  assert.equal(response.cookies[0]?.value, '');
  assert.deepEqual(submittedTokens(hub), []);
  assert.equal((await readSession(hub, cookie)).status, 401);
  assert.doesNotMatch(JSON.stringify(hub.events), /session_1/);
});

test('providers without a logout address return the Hub address', async (t) => {
  const hub = await startTestHub(t);
  const cookie = sessionCookie(await hub.logIn());
  t.mock.method(hub.hub.oauth.options.login, 'logoutUrl', async () => null);

  const response = await hub.visitor('DELETE', '/api/v1/session', { headers: { cookie, origin: hub.url } });

  assert.deepEqual(response.body, { logoutUrl: hub.url });
  assert.deepEqual(await rows(hub), []);
});

test('session identifiers, provider credentials and email stay out of logs', async (t) => {
  const hub = await startTestHub(t);
  const created = t.mock.method(ConsoleSessionRepository.prototype, 'create');
  const cookie = sessionCookie(await hub.logIn());
  const sessionId = created.mock.calls[0]?.arguments[0];
  assert.ok(sessionId);

  await checkDue(hub);
  hub.workos.state.refresh = { status: 400, error: 'invalid_grant' };
  assert.equal((await readSession(hub, cookie)).status, 401);

  const logs = JSON.stringify(hub.events);
  assert.ok(!logs.includes(sessionId));
  assert.doesNotMatch(logs, /refresh_1|session_1|owner@example.com|@fastify\/session|Fe26\.2/i);
  assert.ok(!logs.includes(decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1))));
});

test('the database and WAL contain no readable provider tokens', async (t) => {
  const hub = await startTestHub(t);
  const cookie = sessionCookie(await hub.logIn());
  await checkDue(hub);
  hub.workos.state.refresh = { refreshToken: 'private-rotated-token' };
  assert.equal((await readSession(hub, cookie)).status, 200);

  for (const path of [hub.paths.database, `${hub.paths.database}-wal`]) {
    const file = await readFile(path);
    for (const value of ['refresh_1', 'session_1', 'private-rotated-token']) {
      assert.equal(file.includes(value), false);
    }
  }
});

test('MCP, relay and OAuth routes never open a console session', async (t) => {
  const hub = await startTestHub(t);
  const cookie = sessionCookie(await hub.logIn());
  await checkDue(hub);
  const lookups = t.mock.method(ConsoleSessionRepository.prototype, 'find');

  for (const path of ['/mcp', '/oauth/jwks', '/api/v1/relay-connection', '/.well-known/oauth-authorization-server']) {
    const response = await hub.visitor('GET', path, { headers: { cookie } });
    assert.ok(!response.cookies.some(({ name }) => name === '__Host-hub_session'), path);
  }

  assert.equal(lookups.mock.callCount(), 0);
  assert.deepEqual(submittedTokens(hub), []);
});

test('a Hub restart preserves a live session', async (t) => {
  const hub = await startTestHub(t);
  const cookie = sessionCookie(await hub.logIn());

  await hub.hub.close();

  assert.equal(await afterRestart(hub, cookie), 200);
});

for (const format of ['sqlite', 'age']) {
  test(`restoring ${format} does not revive a session`, async (t) => {
    const hub = await startTestHub(t);
    const cookie = sessionCookie(await hub.logIn());
    const password = 'test backup passphrase';
    let source = join(hub.paths.backups, 'session.sqlite');
    if (format === 'sqlite') {
      await snapshotDatabase(hub.paths.database, source);
    } else {
      source = await exportHub(hub.paths, password);
    }

    assert.equal((await readSession(hub, cookie)).status, 200);
    await hub.hub.close();
    await restoreHub(hub.paths, source, true, async () => password);

    assert.deepEqual(await rows(hub), []);
    assert.equal(await afterRestart(hub, cookie), 401);
  });
}
