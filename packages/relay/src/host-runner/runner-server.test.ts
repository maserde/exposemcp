import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import {
  authenticateToServer,
  CLOSE_CODES,
  createKeyPair,
  type PublicKey,
  RUNNER_CONNECTION_PATH,
  RUNNER_LINK,
  RUNNER_PAIRING_PATH,
  replacePrivateFile,
} from '@mcp-platform/shared';
import pino from 'pino';
import { WebSocket } from 'ws';
import { startFakeRunner } from '../testing/fake-runner.ts';
import { issueRunnerToken, readRunnerFile, unpairRunner } from './pairing-store.ts';
import { RunnerServer } from './runner-server.ts';

/** Uses a temporary pairing file and an ephemeral TCP port. */
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'runner-server-'));
  const file = join(dir, 'runner.json');
  const logs: string[] = [];
  const logger = pino(
    { level: 'debug', serializers: { error: pino.stdSerializers.errWithCause } },
    { write: (line) => logs.push(line) },
  );
  const server = new RunnerServer({ file, port: 0, logger, onChange: () => {}, onApproval: () => {} });
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const port = await server.start();
  const url = `http://127.0.0.1:${port}`;
  return { file, server, url, logs, wsUrl: `ws://127.0.0.1:${port}${RUNNER_CONNECTION_PATH}` };
}

/** Sends a pairing request without echoing its credentials. */
async function post(url: string, token: string, publicKey: PublicKey, origin?: string) {
  return fetch(new URL(RUNNER_PAIRING_PATH, url), {
    method: 'POST',
    headers: origin === undefined ? undefined : { origin },
    body: JSON.stringify({ token, publicKey }),
  });
}

test('pairing is private, expires, rejects browser requests and consumes a token only once', {
  timeout: 6_000,
}, async (t) => {
  const { file, server, url, wsUrl, logs } = await setup(t);
  const { publicKey } = await createKeyPair();
  const old = await issueRunnerToken(file);
  const expired = await issueRunnerToken(file);
  const saved = await readRunnerFile(file);
  assert.ok(saved?.pairing);
  await replacePrivateFile(file, { ...saved, pairing: { ...saved.pairing, expiresAt: new Date(0).toISOString() } });
  const assertRefused = async (response: Response) => {
    assert.equal(response.status, 401);
    assert.equal((await response.json()).title, 'The pairing token is not valid.');
  };
  await assertRefused(await post(url, expired.token, publicKey));
  const next = await issueRunnerToken(file);
  await assertRefused(await post(url, old.token, publicKey));
  await assertRefused(await post(url, 'wrong', publicKey));

  const browser = await post(url, next.token, publicKey, 'null');
  assert.equal(browser.status, 403);
  await browser.body?.cancel();
  const noRoute = await fetch(url);
  assert.equal(noRoute.status, 404);
  await noRoute.body?.cancel();
  const large = await fetch(new URL(RUNNER_PAIRING_PATH, url), { method: 'POST', body: 'x'.repeat(10_001) });
  assert.equal(large.status, 413);
  await large.body?.cancel();
  const browserSocket = new WebSocket(wsUrl, { origin: 'https://browser.invalid' });
  await assert.rejects(once(browserSocket, 'open'), /Unexpected server response: 403/);

  const responses = await Promise.all([post(url, next.token, publicKey), post(url, next.token, publicKey)]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 401]);
  await Promise.all(responses.map((response) => (response.status === 401 ? assertRefused(response) : response.json())));
  await assertRefused(await post(url, next.token, publicKey));
  assert.equal(server.paired, true);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok(!(await readFile(file, 'utf8')).includes(next.token));
  assert.equal((await readRunnerFile(file))?.pairing, null);
  for (const secret of [old.token, expired.token, next.token, publicKey.x, saved.keyPair.privateKey.d]) {
    assert.ok(!logs.some((line) => line.includes(secret)), 'A pairing credential reached a log line');
  }
});

/** Opens a socket that the server must refuse, and verifies the protocol close code. */
async function refuse(url: string, identity: Parameters<typeof authenticateToServer>[2]): Promise<void> {
  const socket = new WebSocket(url);
  const closed = once(socket, 'close');
  await assert.rejects(authenticateToServer(socket, RUNNER_LINK, identity), /connection closed/);
  assert.equal((await closed)[0], CLOSE_CODES.refused);
}

test('requires the currently paired key and replaces only authenticated connections', { timeout: 6_000 }, async (t) => {
  const { file, server, url, wsUrl } = await setup(t);
  const unrelated = await createKeyPair();
  await refuse(wsUrl, { id: 'unpaired', keyPair: unrelated, serverKey: () => unrelated.publicKey });
  const fake = await startFakeRunner(t, url, (await issueRunnerToken(file)).token);
  const first = fake.connection.socket;
  assert.ok(first);
  await refuse(wsUrl, { ...fake.identity, keyPair: unrelated });
  assert.ok(server.connection);
  assert.equal(first.readyState, WebSocket.OPEN);

  const replaced = once(first, 'close');
  const second = new WebSocket(wsUrl);
  t.after(() => second.terminate());
  await authenticateToServer(second, RUNNER_LINK, fake.identity);
  assert.equal((await replaced)[0], CLOSE_CODES.replaced);
  fake.connection.close();

  const disconnected = once(second, 'close');
  const newRunner = await startFakeRunner(t, url, (await issueRunnerToken(file)).token);
  assert.equal((await disconnected)[0], CLOSE_CODES.unpaired);
  await refuse(wsUrl, fake.identity);
  const current = newRunner.connection.socket;
  assert.ok(current);
  const unpaired = once(current, 'close');
  await unpairRunner(file);
  await server.reload();
  assert.equal((await unpaired)[0], CLOSE_CODES.unpaired);
  newRunner.connection.close();
  assert.equal(server.connection, undefined);
  await refuse(wsUrl, newRunner.identity);
});

test('logs why authentication was refused without logging proof material', { timeout: 6_000 }, async (t) => {
  const { file, url, wsUrl, logs } = await setup(t);
  const wrong = await createKeyPair();
  await refuse(wsUrl, { id: 'unpaired', keyPair: wrong, serverKey: () => wrong.publicKey });
  const { token } = await issueRunnerToken(file);
  const fake = await startFakeRunner(t, url, token);
  await refuse(wsUrl, { ...fake.identity, keyPair: wrong });

  const wrongVersion = new WebSocket(wsUrl);
  t.after(() => wrongVersion.terminate());
  const versionClosed = once(wrongVersion, 'close');
  await once(wrongVersion, 'message');
  const fakeProof = 'private-proof-fixture';
  wrongVersion.send(
    JSON.stringify({
      type: 'authenticate',
      protocolVersion: RUNNER_LINK.version + 1,
      relayId: fake.identity.id,
      nonce: 'x'.repeat(43),
      proof: fakeProof,
    }),
  );
  assert.equal((await versionClosed)[0], CLOSE_CODES.refused);

  const malformed = new WebSocket(wsUrl);
  t.after(() => malformed.terminate());
  const malformedClosed = once(malformed, 'close');
  await once(malformed, 'message');
  malformed.send(fakeProof);
  assert.equal((await malformedClosed)[0], CLOSE_CODES.refused);

  const refusals = logs.map((line) => JSON.parse(line)).filter(({ event }) => event === 'runner_connection_refused');
  assert.equal(refusals.length, 4);
  assert.match(refusals[0]?.error?.message, /not paired/);
  assert.equal(refusals[1]?.error?.code, 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED');
  assert.match(refusals[2]?.error?.message, /uses protocol version/);
  assert.equal(refusals[3]?.error?.message, 'Received a message that is not valid');
  for (const secret of [token, fakeProof, wrong.privateKey.d, fake.identity.keyPair.privateKey.d]) {
    assert.ok(!logs.some((line) => line.includes(secret)), 'Authentication material reached the log');
  }
});

test('logs only schema codes and paths for an invalid authenticated frame', { timeout: 6_000 }, async (t) => {
  const { file, url, logs } = await setup(t);
  const fake = await startFakeRunner(t, url, (await issueRunnerToken(file)).token);
  const socket = fake.connection.socket;
  assert.ok(socket);
  const closed = once(socket, 'close');
  const privateOutput = 'private-runner-output';
  socket.send(JSON.stringify({ type: 'output', id: 'run', line: { privateOutput } }));
  assert.equal((await closed)[0], CLOSE_CODES.protocolError);
  fake.connection.close();
  const entry = logs.map((line) => JSON.parse(line)).find(({ event }) => event === 'runner_invalid_message');
  assert.deepEqual(entry?.issues, [{ path: ['line'], code: 'invalid_type' }]);
  assert.ok(!logs.some((line) => line.includes(privateOutput)));
});

test('logs pairing storage failures without logging malformed request bodies', { timeout: 6_000 }, async (t) => {
  const { file, url, logs } = await setup(t);
  const { token } = await issueRunnerToken(file);
  const privateBody = 'private-pairing-body';
  const malformed = await fetch(new URL(RUNNER_PAIRING_PATH, url), { method: 'POST', body: privateBody });
  assert.equal(malformed.status, 400);
  await malformed.body?.cancel();
  await writeFile(file, '{broken');
  const { publicKey } = await createKeyPair();
  const failed = await post(url, token, publicKey);
  assert.equal(failed.status, 500);
  await failed.body?.cancel();
  const entries = logs.map((line) => JSON.parse(line));
  assert.equal(entries.find(({ event }) => event === 'runner_pairing_invalid_json')?.error, undefined);
  assert.match(
    entries.find(({ event }) => event === 'runner_pairing_failed')?.error?.message,
    /runner\.json is damaged/,
  );
  assert.ok(!logs.some((line) => line.includes(privateBody) || line.includes(token)));
});

test('a stale pairing lock reports its full path and safe recovery', { timeout: 6_000 }, async (t) => {
  const { file } = await setup(t);
  const lock = `${file}.lock`;
  await mkdir(lock);
  await assert.rejects(issueRunnerToken(file), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.ok(error.message.includes(lock));
    assert.match(error.message, /Delete this folder only when no other pairing command is running/);
    return true;
  });
  assert.ok((await stat(lock)).isDirectory());
});
