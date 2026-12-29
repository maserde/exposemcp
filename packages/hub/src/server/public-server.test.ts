import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { connect } from 'node:net';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRestApp } from '@exposemcp/hub/http/rest-app.ts';
import { startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import pino from 'pino';
import { WebSocket } from 'ws';
import { type OwnerServices, registerOwnerRoutes } from './owner-routes.ts';

const TEST_TIMEOUT_MS = 3_000;

test('a management route without an action aborts startup', async (t) => {
  const app = createRestApp(pino({ level: 'silent' }));
  t.after(() => app.close());
  app.register(async (management) => {
    // No route handlers run during registration, so this fixture does not need services.
    registerOwnerRoutes(management, {} as OwnerServices);
    management.get('/api/v1/missing-action', async () => ({}));
  });
  await assert.rejects(
    async () => app.ready(),
    /Management route GET \/api\/v1\/missing-action must declare a valid config\.action or owner_only\./,
  );
});

/** Returns the HTTP status of a WebSocket upgrade attempt, including an unexpected handshake. */
function upgradeStatus(url: URL, method: 'GET' | 'POST' | 'HEAD', host: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const client = request(url, {
      method,
      headers: {
        Host: host,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
      },
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    });
    client.once('response', (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
      response.once('error', reject);
    });
    client.once('upgrade', (response, socket) => {
      socket.end();
      resolve(response.statusCode);
    });
    client.once('error', reject);
    client.end();
  });
}

test('the public server refuses non-Relay upgrades without switching protocols', async (t) => {
  const { url } = await startTestHub(t);
  const { host } = new URL(url);
  const cases = [
    ['GET', '/nope', host],
    ['GET', '/health', host],
    ['GET', '/mcp', host],
    ['GET', '/auth/login', host],
    ['GET', '/api/v1/session', host],
    ['POST', '/api/v1/relay-connection', host],
    ['HEAD', '/api/v1/relay-connection', host],
    ['GET', '/api/v1/relay-connection?other=1', host],
    ['GET', '/api/v1/relay-connection', 'mcp.example.com'],
  ] as const;
  for (const [method, path, hostname] of cases) {
    const status = await upgradeStatus(new URL(path, url), method, hostname);
    assert.equal(status, 404, `${method} ${path} on ${hostname} must return 404, not 101`);
  }
});

test('a plain GET to the Relay connection path returns the address not found problem', async (t) => {
  const { visitor } = await startTestHub(t);
  const response = await visitor('GET', '/api/v1/relay-connection');
  assert.equal(response.status, 404);
  assert.equal(response.headers['content-type'], 'application/problem+json; charset=utf-8');
  const { requestId, ...problem } = response.body;
  assert.equal(typeof requestId, 'string');
  assert.ok(requestId.length > 0);
  assert.deepEqual(problem, {
    type: 'about:blank',
    title: 'Request failed',
    status: 404,
    code: 'not_found',
    detail: 'This address does not exist.',
  });
});

test('a socket that never authenticates does not delay public server shutdown', async (t) => {
  const { hub, url } = await startTestHub(t);
  const relayUrl = new URL('/api/v1/relay-connection', url);
  relayUrl.protocol = 'ws:';
  const socket = new WebSocket(relayUrl);
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(TEST_TIMEOUT_MS) });
    const closed = once(socket, 'close', { signal: AbortSignal.timeout(TEST_TIMEOUT_MS) });
    await Promise.all([closed, hub.publicServer.close()]);
  } finally {
    socket.terminate();
  }
});

/** Requests an upgrade over a raw connection and resets it, at once or after the first bytes of the answer. */
async function resetUpgrade(url: URL, waitForAnswer: boolean): Promise<void> {
  const socket = connect(Number(url.port), url.hostname);
  await once(socket, 'connect');
  const answered = waitForAnswer ? once(socket, 'data', { signal: AbortSignal.timeout(TEST_TIMEOUT_MS) }) : undefined;
  const lines = [`GET ${url.pathname} HTTP/1.1`, `Host: ${url.host}`, 'Connection: Upgrade', 'Upgrade: websocket'];
  await new Promise((resolve) => socket.write(`${lines.join('\r\n')}\r\n\r\n`, resolve));
  await answered;
  socket.resetAndDestroy();
}

test('a client that resets a refused upgrade does not cause an uncaught error', async (t) => {
  const { url } = await startTestHub(t);
  for (const waitForAnswer of [false, true]) {
    for (let i = 0; i < 10; i++) {
      await resetUpgrade(new URL('/nope', url), waitForAnswer);
    }
  }
  // The error of a reset socket arrives a moment later, and the test runner fails the test for an uncaught error.
  await sleep(200);
  assert.equal((await fetch(new URL('/health', url))).status, 200);
});
