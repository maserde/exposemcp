import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import { AuditLog } from '@exposemcp/hub/audit/audit-log.ts';
import type { LogFollowerEntry } from '@exposemcp/shared';
import { appendLogLine, LogFollower } from '@exposemcp/shared';
import { CompactEncrypt, compactDecrypt } from 'jose';
import pino from 'pino';
import type { LokiStream } from './loki-push.ts';
import { createLokiSender, testLoki } from './loki-sender.ts';

interface LokiFixture {
  dir: string;
  server: Server;
  follow: (send: FollowerSend, types: FollowerTypes) => LogFollower;
}
type FollowerConfig = ConstructorParameters<typeof LogFollower>[0];
type FollowerSend = FollowerConfig['send'];
type FollowerTypes = FollowerConfig['types'];
interface WindowedLoki {
  send: FollowerSend;
  accepted: string[];
  pushes: LokiStream[][];
}

const host = '127.0.0.1';
const time = '2026-12-25T00:00:00.123456789Z';
const app = { time, service: 'hub', level: 'info', message: 'fixture' };
const config = { username: 'local-test', password: 'fixture-login-password', tenantId: 'tenant-fixture' };

/** Parses the JSON sent to the real loopback server. */
async function pushBody(req: IncomingMessage): Promise<LokiStream[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }
  return (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { streams: LokiStream[] }).streams;
}

/** Starts a loopback fixture; ephemeral ports let the test file run in parallel. */
async function listen(server: Server, port: number = 0): Promise<number> {
  server.listen(port, host);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return address.port;
}

/** Closes the fixture even if a test aborted while a request was open. */
async function stop(server: Server): Promise<void> {
  if (!server.listening) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

/** Gives background deliveries a short deadline without a fixed wait on success. */
async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = performance.now() + 3000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, 'Timed out waiting for fake Loki');
    await delay(5);
  }
}

/** Returns a disposable log directory and owns the fixture server and follower shutdown. */
async function fixture(
  t: TestContext,
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
): Promise<LokiFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-loki-'));
  const server = createServer((req, res) => {
    void Promise.resolve()
      .then(() => handle(req, res))
      .catch((error: unknown) => {
        t.diagnostic(`Fake Loki handler failed: ${error instanceof Error ? error.name : 'unknown error'}`);
        res.writeHead(500).end();
      });
  });
  let follower: LogFollower | undefined;
  t.after(async () => {
    try {
      await stop(server);
      await follower?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  return {
    dir,
    server,
    follow(
      send: ConstructorParameters<typeof LogFollower>[0]['send'],
      types: ConstructorParameters<typeof LogFollower>[0]['types'],
    ): LogFollower {
      follower = new LogFollower({
        dir,
        types,
        send,
        checkpointFile: join(dir, 'positions.json'),
        maxLines: 2,
        pollIntervalMs: 15,
      });
      follower.start();
      return follower;
    },
  };
}

test('retries when Loki is down, then returns 500, and delivers every line in order', { timeout: 4500 }, async (t) => {
  const received: string[] = [];
  const batches: string[][] = [];
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  const { dir, server, follow } = await fixture(t, async (req, res) => {
    const streams = await pushBody(req);
    const messages = streams.flatMap(({ values }) => values.map(([, line]) => String(JSON.parse(line).message)));
    batches.push(messages);
    if (batches.length === 1) {
      res.writeHead(500).end('Fixture outage');
      return;
    }
    received.push(...messages);
    res.writeHead(204).end();
  });
  const port = await listen(server);
  await stop(server);
  const expected = ['first', 'second', 'third', 'fourth', 'fifth'];
  for (const message of expected) {
    appendLogLine(dir, 'app', time, JSON.stringify({ ...app, message }));
  }
  const send = createLokiSender(
    { url: `http://${host}:${port}` },
    { decrypt: async () => assert.fail('Unexpected decrypt') },
  );
  const follower = follow(send, ['app']);
  await waitFor(() => stderr.mock.calls.some((call) => String(call.arguments[0]).includes('log_follower_failed')));
  await assert.rejects(readFile(join(dir, 'positions.json')), { code: 'ENOENT' });
  await listen(server, port);
  await waitFor(() => received.length === expected.length);
  await follower.close();
  assert.deepEqual(received, expected);
  assert.deepEqual(batches, [['first', 'second'], ['first', 'second'], ['third', 'fourth'], ['fifth']]);
  const diagnostics = stderr.mock.calls.map((call) => String(call.arguments[0]));
  assert.equal(diagnostics.filter((line) => line.includes('log_follower_failed')).length, 1);
  assert.equal(diagnostics.filter((line) => line.includes('log_follower_recovered')).length, 1);
});

test('keeps masked input encrypted on disk and sends only readable, already masked input to Loki', {
  timeout: 4500,
}, async (t) => {
  const streams: LokiStream[] = [];
  const { dir, server, follow } = await fixture(t, async (req, res) => {
    streams.push(...(await pushBody(req)));
    res.writeHead(204).end();
  });
  const port = await listen(server);
  const key = randomBytes(32);
  const audit = new AuditLog({
    dir,
    logger: pino({ level: 'silent' }),
    append: appendLogLine,
    encrypt: (text) =>
      new CompactEncrypt(Buffer.from(text)).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).encrypt(key),
  });
  const secret = 'fixture-hidden-value';
  const readable = 'visible audit text';
  await audit.record({
    time,
    requestId: 'req-1',
    credentialId: 'key-1',
    credentialName: 'Integration',
    clientId: null,
    relayId: 'relay-1',
    mcpId: 'mcp-1',
    mcpToolGroupId: null,
    mcpToolGroup: null,
    mcp: 'demo',
    tool: 'read',
    result: 'success',
    code: null,
    durationMs: 1,
    message: 'Finished call',
    inputs: { params: [{ nested: { APIKeyBackup: secret, query: readable } }] },
  });
  const auditFile = await readFile(join(dir, 'audit-2026-12-25.log'), 'utf8');
  const inputsFile = await readFile(join(dir, 'audit-inputs-2026-12-25.log'), 'utf8');
  for (const text of [auditFile, inputsFile]) {
    assert.ok(!text.includes(secret));
    assert.ok(!text.includes(readable));
  }
  const ciphertext: string = JSON.parse(inputsFile).inputs;
  const send = createLokiSender(
    { url: `http://${host}:${port}` },
    {
      decrypt: async (text) => Buffer.from((await compactDecrypt(text, key)).plaintext).toString('utf8'),
    },
  );
  const follower = follow(send, ['audit', 'audit-inputs']);
  await waitFor(() => streams.length === 2);
  await follower.close();
  const auditStream = streams.find(({ stream }) => stream.type === 'audit');
  const inputStream = streams.find(({ stream }) => stream.type === 'audit-inputs');
  assert.deepEqual(auditStream?.stream, { service: 'hub', type: 'audit', level: 'info', mcp: 'demo' });
  assert.deepEqual(inputStream?.stream, { service: 'hub', type: 'audit-inputs', level: 'info', mcp: 'demo' });
  assert.equal(auditStream?.values[0]?.[0], '1798156800123456789');
  const sent = JSON.stringify(streams);
  assert.ok(!sent.includes(secret) && !sent.includes(ciphertext));
  const sentInput = JSON.parse(inputStream?.values[0]?.[1] ?? 'null');
  assert.equal(sentInput.requestId, 'req-1');
  assert.deepEqual(JSON.parse(sentInput.inputs), {
    params: [{ nested: { APIKeyBackup: '[Redacted]', query: readable } }],
  });
});

const UNREADABLE_TEST_TIMEOUT_MS = 4_500;

/** Appends an isolated audit input to the follower fixture. */
function appendInput(dir: string, inputs: string): void {
  appendLogLine(
    dir,
    'audit-inputs',
    time,
    JSON.stringify({ time, requestId: inputs, mcp: 'demo', tool: 'read', inputs }),
  );
}

/** Checks that unreadable inputs do not block delivery or cause replay on a normal restart. */
test('skips an unreadable input and delivers valid inputs once across a restart', {
  timeout: UNREADABLE_TEST_TIMEOUT_MS,
}, async (t: TestContext): Promise<void> => {
  const consumed: string[] = [];
  const unreadable = 'fixture-unreadable-ciphertext';
  const before = 'before';
  const after = 'after';
  const afterRestart = 'after restart';
  const stderr = t.mock.method(process.stderr, 'write', (): boolean => true);
  const { dir, server, follow } = await fixture(t, async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    for (const { values } of await pushBody(req)) {
      for (const [, line] of values) {
        const entry: unknown = JSON.parse(line);
        assert.ok(entry && typeof entry === 'object' && 'inputs' in entry && typeof entry.inputs === 'string');
        consumed.push(entry.inputs);
      }
    }
    res.writeHead(204).end();
  });
  const port = await listen(server);
  const send = createLokiSender(
    { url: `http://${host}:${port}` },
    {
      decrypt: async (inputs: string): Promise<string> => {
        if (inputs === unreadable) {
          throw new Error(inputs);
        }
        return inputs;
      },
    },
  );
  for (const inputs of [before, unreadable, after]) {
    appendInput(dir, inputs);
  }
  const firstRun = follow(send, ['audit-inputs']);
  await waitFor((): boolean => consumed.includes(after));
  await firstRun.close();
  appendInput(dir, afterRestart);
  const restarted = follow(send, ['audit-inputs']);
  await waitFor((): boolean => consumed.includes(afterRestart));
  await restarted.close();
  assert.deepEqual(consumed, [before, after, afterRestart]);
  type StderrWriteCall = (typeof stderr.mock.calls)[number];
  const diagnostics = stderr.mock.calls.map((call: StderrWriteCall): string => String(call.arguments[0]));
  const warnings = diagnostics.filter((line: string): boolean => line.includes('loki_unreadable_entries_skipped'));
  assert.deepEqual(
    warnings.map((line: string): unknown => JSON.parse(line).count),
    [1],
  );
  assert.equal(diagnostics.join('').includes(unreadable), false);
});

test('isolates 400 too-old samples in a mixed batch and advances the follower', { timeout: 4500 }, async (t) => {
  const kept: string[] = [];
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  const { dir, server, follow } = await fixture(t, async (req, res) => {
    const values = (await pushBody(req)).flatMap((stream) => stream.values);
    if (values.some(([timestamp]) => BigInt(timestamp) < 1798156860000000000n)) {
      res
        .writeHead(400)
        .end(
          '1 error like: entry for stream \'{service="hub"}\' has timestamp too old: 2026-12-25T00:00:00Z, oldest acceptable timestamp is: 2026-12-25T00:01:00Z',
        );
      return;
    }
    kept.push(...values.map(([, line]) => String(JSON.parse(line).message)));
    res.writeHead(204).end();
  });
  const port = await listen(server);
  for (const [message, timestamp] of [
    ['expired', time],
    ['fresh', '2026-12-25T00:02:00Z'],
    ['next batch', '2026-12-25T00:03:00Z'],
  ] as const) {
    appendLogLine(dir, 'app', timestamp, JSON.stringify({ ...app, time: timestamp, message }));
  }
  const follower = follow(
    createLokiSender({ url: `http://${host}:${port}` }, { decrypt: async () => assert.fail('Unexpected decrypt') }),
    ['app'],
  );
  await waitFor(() => kept.length === 2);
  await follower.close();
  assert.deepEqual(kept, ['fresh', 'next batch']);
  const warnings = stderr.mock.calls
    .map((call) => String(call.arguments[0]))
    .filter((line) => line.includes('loki_old_entries_skipped'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? '', /"count":1/);
});

test('probes with a real line and never exposes credentials from failed responses', { timeout: 4500 }, async (t) => {
  const requests: { req: IncomingMessage; streams: LokiStream[] }[] = [];
  let status = 204;
  const { server } = await fixture(t, async (req, res) => {
    requests.push({ req, streams: await pushBody(req) });
    res.writeHead(status).end(status === 204 ? undefined : `Echoed fixture: ${config.password}`);
  });
  const port = await listen(server);
  const settings = { ...config, url: `http://${host}:${port}/proxy/` };
  await testLoki(settings);
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.equal(request?.req.url, '/proxy/loki/api/v1/push');
  assert.equal(request?.req.method, 'POST');
  assert.equal(request?.req.headers['content-type'], 'application/json');
  assert.equal(request?.req.headers['x-scope-orgid'], config.tenantId);
  const auth = Buffer.from(`${config.username}:${config.password}`).toString('base64');
  assert.ok(request?.req.headers.authorization === `Basic ${auth}`);
  const probe = request?.streams[0];
  assert.deepEqual(probe?.stream, { service: 'loki-check', type: 'app', level: 'info' });
  const [timestamp, line] = probe?.values[0] ?? [];
  const parsed = JSON.parse(line ?? 'null');
  assert.equal(parsed.event, 'loki_connection_test');
  assert.equal(timestamp, (BigInt(Date.parse(parsed.time)) * 1_000_000n).toString());

  for (const [code, message] of [
    [401, /authentication rejected/],
    [403, /access denied/],
    [429, /rate limited/],
    [500, /HTTP 500/],
    [400, /HTTP 400/],
    [260, /ingestion is blocked/],
  ] as const) {
    status = code;
    await assert.rejects(testLoki(settings), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, message);
      assert.ok(!inspect(error).includes(config.password) && !inspect(error).includes(auth));
      return true;
    });
  }
  await assert.rejects(testLoki({ url: `http://user:${config.password}@${host}:${port}` }), (error: unknown) => {
    assert.ok(error instanceof Error && /embedded credentials/.test(error.message));
    assert.ok(!inspect(error).includes(config.password));
    return true;
  });
});

const minuteNs = 60_000_000_000n;
const dayMinutes = 24 * 60;
const nowMs = Date.parse('2026-12-25T12:00:00.000Z');
const nowNs = BigInt(nowMs) * 1_000_000n;

/** Accepts valid lines even on a 400 and keeps the newest timestamp per stream across pushes. */
async function windowedLoki(t: TestContext): Promise<WindowedLoki> {
  const newest = new Map<string, bigint>();
  const accepted: string[] = [];
  const pushes: LokiStream[][] = [];
  const { server } = await fixture(t, async (req, res) => {
    const streams = await pushBody(req);
    pushes.push(streams);
    const failures = new Set<string>();
    for (const { stream, values } of streams) {
      const key = JSON.stringify(Object.entries(stream).sort());
      for (const [timestamp, line] of values) {
        const ns = BigInt(timestamp);
        if (ns < nowNs - BigInt(7 * dayMinutes) * minuteNs) {
          failures.add('entry for stream fixture has timestamp too old: outside the seven-day limit');
          continue;
        }
        const latest = newest.get(key);
        if (latest !== undefined && ns < latest - 60n * minuteNs) {
          failures.add('entry too far behind: outside the one-hour stream window');
          continue;
        }
        accepted.push(String(JSON.parse(line).message));
        if (latest === undefined || ns > latest) {
          newest.set(key, ns);
        }
      }
    }
    res.writeHead(failures.size > 0 ? 400 : 204).end([...failures].join('\n'));
  });
  const port = await listen(server);
  const send = createLokiSender(
    { url: `http://${host}:${port}` },
    { decrypt: async () => assert.fail('Unexpected decrypt') },
  );
  return { send, accepted, pushes };
}

/** Builds a log entry relative to the fixture clock. */
function agedEntry(message: string, minutes: number, type: 'app' | 'audit' = 'app', mcp?: string): LogFollowerEntry {
  return {
    type,
    entry: {
      ...app,
      message,
      time: new Date(nowMs - minutes * 60_000).toISOString(),
      mcp,
    },
  };
}

test('splits historical pushes before partial acceptance can move the stream window', { timeout: 4500 }, async (t) => {
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  const { send, accepted, pushes } = await windowedLoki(t);
  await send([
    agedEntry('30 days', 30 * dayMinutes),
    agedEntry('8 days', 8 * dayMinutes),
    agedEntry('6 days', 6 * dayMinutes),
    agedEntry('5 minutes', 5),
    agedEntry('4 minutes', 4),
  ]);
  assert.deepEqual(accepted, ['6 days', '5 minutes', '4 minutes']);
  await send([agedEntry('3 hours, same stream', 180)]);
  assert.deepEqual(accepted, ['6 days', '5 minutes', '4 minutes']);
  assert.deepEqual(
    pushes.map((streams) => streams.flatMap(({ values }) => values.map(([, line]) => JSON.parse(line).message))),
    [['30 days'], ['8 days'], ['6 days'], ['5 minutes', '4 minutes'], ['3 hours, same stream']],
  );
  const counts = stderr.mock.calls
    .map((call) => String(call.arguments[0]))
    .filter((text) => text.includes('loki_old_entries_skipped'))
    .map((text) => JSON.parse(text).count);
  assert.deepEqual(counts, [2, 1]);
});

test('allows exactly thirty minutes per stream, not per request', { timeout: 4500 }, async (t) => {
  const { send, accepted, pushes } = await windowedLoki(t);
  await send([
    agedEntry('MCP A start', 61, 'audit', 'a'),
    agedEntry('MCP B current', 0, 'audit', 'b'),
    agedEntry('MCP A boundary', 31, 'audit', 'a'),
    agedEntry('MCP A outside', 30, 'audit', 'a'),
  ]);
  assert.deepEqual(
    pushes.map((streams) => streams.map(({ values }) => values.length)),
    [[2, 1], [1]],
  );
  assert.deepEqual(accepted, ['MCP A start', 'MCP A boundary', 'MCP B current', 'MCP A outside']);
});
