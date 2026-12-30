import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { parseMcpConfig } from '@exposemcp/relay/config/parse-mcp-config.ts';
import { CallError, createLogger } from '@exposemcp/shared';
import { toNodeHandler } from '@modelcontextprotocol/node';
import {
  createMcpHandler,
  isJSONRPCRequest,
  legacyStatelessFallback,
  ProtocolError,
  Server,
} from '@modelcontextprotocol/server';
import pino from 'pino';
import { McpConnection } from './mcp-connection.ts';
import { mcpErrorForLog } from './mcp-error-diagnostics.ts';

interface ListeningFixture {
  url: string;
  close: () => Promise<void>;
}

const logger = pino({ level: 'silent' });

/** Run an isolated HTTP fixture on an ephemeral loopback port. */
async function listen(handle: RequestListener): Promise<ListeningFixture> {
  const server = createServer(handle);
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    async close(): Promise<void> {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

/** Waits for a snapshot and leaves no timer. Changes of the system clock do not affect the limit. */
async function waitFor(check: () => boolean, timeoutMs: number = 3_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    assert.ok(performance.now() < deadline, 'Expected MCP snapshot did not arrive.');
    await delay(10);
  }
}

test('reads every page after connect and list changes, and never replays a rejected call', {
  timeout: 6_000,
}, async (t) => {
  let secondTool = 'second';
  let calls = 0;
  const cursors: (string | undefined)[] = [];
  const handler = createMcpHandler(() => {
    const server = new Server(
      { name: 'pages', version: '1.0.0' },
      {
        capabilities: { tools: { listChanged: true } },
      },
    );
    server.setRequestHandler('tools/list', (request) => {
      const cursor = request.params?.cursor;
      cursors.push(cursor);
      return cursor === undefined
        ? { tools: [{ name: 'first', inputSchema: { type: 'object' } }], nextCursor: 'page-2' }
        : { tools: [{ name: secondTool, inputSchema: { type: 'object' } }] };
    });
    server.setRequestHandler('tools/call', () => {
      calls += 1;
      throw new ProtocolError(-32020, 'Fixture header mismatch.');
    });
    return server;
  });
  const fixture = await listen(toNodeHandler(handler));
  const connection = new McpConnection({ name: 'pages', type: 'http', url: fixture.url }, { logger });
  t.after(async () => {
    await connection.close();
    await handler.close();
    await fixture.close();
  });
  const snapshots: string[][] = [];
  connection.onChange(() => snapshots.push(connection.summary().tools.map(({ name }) => name)));
  await waitFor(() => snapshots.length === 1);
  assert.deepEqual(snapshots, [['first', 'second']]);
  secondTool = 'replacement';
  handler.notify.toolsChanged();
  await waitFor(() => snapshots.length === 2);
  assert.deepEqual(snapshots, [
    ['first', 'second'],
    ['first', 'replacement'],
  ]);
  assert.deepEqual(cursors, [undefined, 'page-2', undefined, 'page-2']);
  await assert.rejects(
    connection.callTool(
      'first',
      {},
      {
        signal: new AbortController().signal,
        onProgress: () => {},
      },
    ),
    (error) => error instanceof CallError && error.code === 'internal_error' && error.cause instanceof ProtocolError,
  );
  assert.equal(calls, 1);
  assert.equal(connection.summary().status, 'online');
});

test('uses legacy SSE with headers and keeps connecting after an offline call', { timeout: 6_000 }, async (t) => {
  const streamOpened = Promise.withResolvers<ServerResponse>();
  let stream: ServerResponse | undefined;
  let requestsWithHeader = 0;
  const fixture = await listen(async (request, response) => {
    if (request.headers['x-fixture'] !== 'enabled') {
      response.writeHead(403).end();
      return;
    }
    requestsWithHeader += 1;
    if (request.method === 'GET' && request.url === '/mcp') {
      stream = response;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(': waiting\n\n');
      streamOpened.resolve(response);
      return;
    }
    if (request.method !== 'POST' || request.url !== '/messages' || !stream) {
      response.writeHead(404).end();
      return;
    }
    let body = '';
    request.setEncoding('utf8');
    for await (const chunk of request) {
      body += chunk;
    }
    const message: unknown = JSON.parse(body);
    response.writeHead(202).end();
    if (!isJSONRPCRequest(message)) {
      return;
    }
    const send = (payload: object): boolean | undefined =>
      stream?.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...payload })}\n\n`);
    switch (message.method) {
      case 'initialize':
        send({
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'fixture', version: '1.0.0' },
          },
        });
        break;
      case 'tools/list':
        send({ result: { tools: [{ name: 'legacy-tool', inputSchema: { type: 'object' } }] } });
        break;
      case 'tools/call':
        send({ result: { content: [{ type: 'text', text: 'legacy fixture' }] } });
        break;
      case 'ping':
        send({ result: {} });
        break;
      default:
        send({ error: { code: -32601, message: 'Method not found' } });
    }
  });
  const connection = new McpConnection(
    { name: 'legacy-sse', type: 'sse', url: fixture.url, headers: { 'X-Fixture': 'enabled' } },
    { logger },
  );
  t.after(async () => {
    await connection.close();
    await fixture.close();
  });
  const firstStream = await streamOpened.promise;
  await assert.rejects(
    connection.callTool(
      'legacy-tool',
      {},
      {
        signal: new AbortController().signal,
        onProgress: () => {},
      },
    ),
    (error) => error instanceof CallError && error.code === 'mcp_unavailable',
  );
  firstStream.write('event: endpoint\ndata: /messages\n\n');
  await waitFor(() => connection.summary().status === 'online');
  assert.equal(connection.summary().protocolVersion, '2025-11-25');
  assert.deepEqual(
    connection.summary().tools.map(({ name }) => name),
    ['legacy-tool'],
  );
  const result = await connection.callTool(
    'legacy-tool',
    {},
    {
      signal: new AbortController().signal,
      onProgress: () => {},
    },
  );
  assert.ok(result.content.some(({ type, text }) => type === 'text' && text === 'legacy fixture'));
  assert.ok(requestsWithHeader >= 4);
});

test('close aborts an SSE handshake that has not supplied its endpoint', { timeout: 4_000 }, async (t) => {
  const requested = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  const fixture = await listen((_request, response) => {
    response.once('close', ended.resolve);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(': waiting\n\n');
    requested.resolve();
  });
  const connection = new McpConnection({ name: 'stalled', type: 'sse', url: fixture.url }, { logger });
  t.after(async () => {
    await connection.close();
    await fixture.close();
  });
  await requested.promise;
  await connection.close();
  await ended.promise;
  assert.equal(connection.summary().status, 'offline');
});

test('detects an idle HTTP outage without logging the upstream response body', { timeout: 6_000 }, async (t) => {
  const handler = createMcpHandler(() => new Server({ name: 'idle', version: '1.0.0' }));
  const handle = toNodeHandler(handler);
  const privateMarker = 'fixture-private-response';
  let healthy = true;
  const fixture = await listen((request, response) => {
    if (healthy) {
      void handle(request, response);
    } else {
      response.writeHead(503).end(privateMarker);
    }
  });
  const lines: string[] = [];
  const capture = pino(
    {},
    {
      write(line: string): void {
        lines.push(line);
      },
    },
  );
  const connection = new McpConnection(
    { name: 'idle', type: 'http', url: fixture.url },
    { logger: capture, healthCheckIntervalMs: 80 },
  );
  t.after(async () => {
    await connection.close();
    await handler.close();
    await fixture.close();
  });
  await waitFor(() => connection.summary().status === 'online');
  healthy = false;
  await waitFor(() => connection.summary().status === 'offline');
  const disconnected = lines.find((line) => line.includes('mcp_disconnected'));
  assert.ok(disconnected);
  assert.ok(!lines.some((line) => line.includes(privateMarker)));
  const { type, code, status } = JSON.parse(disconnected).error;
  assert.deepEqual({ type, code, status }, { type: 'SdkHttpError', code: 'CLIENT_HTTP_NOT_IMPLEMENTED', status: 503 });
});

const fastHealth = { healthCheckIntervalMs: 45, healthCheckTimeoutMs: 30 };
const callOptions = { signal: new AbortController().signal, onProgress: () => {} };
const realErrorLogger = { serializers: { error: pino.stdSerializers.errWithCause } };

test('defers periodic health checks while a call is open and checks when it drains', { timeout: 5_000 }, async (t) => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let probes = 0;
  let busy = false;
  const handler = createMcpHandler(() => {
    const server = new Server({ name: 'busy', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler('tools/list', () => ({ tools: [{ name: 'hold', inputSchema: { type: 'object' } }] }));
    server.setRequestHandler('tools/call', async () => {
      busy = true;
      entered.resolve();
      await release.promise;
      busy = false;
      return { content: [] };
    });
    return server;
  });
  const handle = toNodeHandler(handler);
  const fixture = await listen((request, response) => {
    if (request.headers['mcp-method'] === 'server/discover') {
      probes += 1;
      if (busy) {
        response.writeHead(504).end();
        return;
      }
    }
    void handle(request, response);
  });
  const connection = new McpConnection({ name: 'busy', type: 'http', url: fixture.url }, { logger, ...fastHealth });
  t.after(async () => {
    release.resolve();
    await connection.close();
    await handler.close();
    await fixture.close();
  });
  await waitFor(() => connection.summary().status === 'online');
  const baseline = probes;
  const result = connection.callTool('hold', {}, callOptions);
  const finished = assert.doesNotReject(result);
  await entered.promise;
  await delay(150);
  assert.equal(connection.summary().status, 'online');
  assert.equal(probes, baseline);
  release.resolve();
  await finished;
  await waitFor(() => probes > baseline, 500);
});

test('a failed tool POST leaves another call running and triggers an immediate probe', {
  timeout: 6_000,
}, async (t) => {
  let entered = Promise.withResolvers<void>();
  let release = Promise.withResolvers<void>();
  let probes = 0;
  let failProbe = false;
  const handler = createMcpHandler(() => {
    const server = new Server({ name: 'parallel', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler('tools/list', () => ({
      tools: ['hold', 'bad'].map((name) => ({ name, inputSchema: { type: 'object' } })),
    }));
    server.setRequestHandler('tools/call', async () => {
      entered.resolve();
      await release.promise;
      return { content: [] };
    });
    return server;
  });
  const handle = toNodeHandler(handler);
  const fixture = await listen((request, response) => {
    if (request.headers['mcp-method'] === 'server/discover') {
      probes += 1;
      if (failProbe) {
        response.writeHead(503).end();
        return;
      }
    }
    if (request.headers['mcp-name'] === 'bad') {
      switch (request.headers['x-fixture-mode']) {
        case 'reset':
          request.socket.destroy();
          break;
        default:
          response.writeHead(Number(request.headers['x-fixture-mode'])).end();
      }
      return;
    }
    void handle(request, response);
  });
  t.after(async () => {
    await handler.close();
    await fixture.close();
  });
  for (const mode of ['500', '504', 'reset']) {
    await t.test(mode, async (sub) => {
      entered = Promise.withResolvers<void>();
      release = Promise.withResolvers<void>();
      failProbe = false;
      const health = { healthCheckIntervalMs: 15_000, healthCheckTimeoutMs: 100 };
      const connection = new McpConnection(
        { name: 'parallel', type: 'http', url: fixture.url, headers: { 'X-Fixture-Mode': mode } },
        { logger, ...health },
      );
      sub.after(async () => {
        release.resolve();
        await connection.close();
      });
      await waitFor(() => connection.summary().status === 'online');
      const baseline = probes;
      const running = connection.callTool('hold', {}, callOptions);
      const observed = running.then(
        () => true,
        () => false,
      );
      await entered.promise;
      failProbe = true;
      await assert.rejects(
        connection.callTool('bad', {}, callOptions),
        (error) => error instanceof CallError && error.code === 'mcp_unavailable',
      );
      assert.equal(connection.summary().status, 'online');
      await waitFor(() => probes > baseline, 500);
      await delay(120);
      assert.equal(connection.summary().status, 'online');
      failProbe = false;
      release.resolve();
      assert.equal(await observed, true);
      await waitFor(() => probes > baseline + 1, 500);
      assert.equal(connection.summary().status, 'online');
    });
  }
});

test('logs the original error with message, stack, and cause', { timeout: 4_000 }, async (t) => {
  const records: Record<string, unknown>[] = [];
  const capture = pino(realErrorLogger, {
    write: (line: string) => {
      records.push(JSON.parse(line));
    },
  });
  const handler = createMcpHandler(() => new Server({ name: 'logs', version: '1.0.0' }));
  const fixture = await listen(toNodeHandler(handler));
  const connection = new McpConnection({ name: 'logs', type: 'http', url: fixture.url }, { logger: capture });
  t.after(async () => {
    await connection.close();
    await handler.close();
    await fixture.close();
  });
  connection.onChange(() => {
    if (connection.summary().status === 'online') {
      throw new Error('Listener fixture failed', { cause: new Error('Listener root cause') });
    }
  });
  await waitFor(() => records.some(({ level }) => level === 40));
  const warning = records.find(({ level }) => level === 40)!;
  const error = warning.error as { message: string; stack: string; cause: { message: string } };
  assert.equal(error.message, 'Listener fixture failed');
  assert.match(error.stack, /Listener fixture failed/);
  assert.equal(error.cause.message, 'Listener root cause');
  assert.equal(warning.event, 'mcp_listener_failed');
  assert.ok(records.every(({ msg }) => typeof msg === 'string' && msg.length > 0));
});

test('follows a same-origin 307 but refuses a 307 to another origin', { timeout: 5_000 }, async (t) => {
  let received = 0;
  const handler = createMcpHandler(() => new Server({ name: 'slash', version: '1.0.0' }));
  const handle = toNodeHandler(handler);
  const other = await listen((_request, response) => {
    received += 1;
    response.writeHead(403).end();
  });
  const fixture = await listen((request, response) => {
    if (request.url === '/cross') {
      response.writeHead(307, { location: other.url }).end();
    } else if (request.url === '/mcp') {
      response.writeHead(307, { location: '/mcp/' }).end();
    } else if (request.headers['x-fixture'] === 'present') {
      void handle(request, response);
    } else {
      response.writeHead(403).end();
    }
  });
  const headers = { 'X-Fixture': 'present' };
  const records: Record<string, unknown>[] = [];
  const capture = pino(realErrorLogger, {
    write: (line: string) => {
      records.push(JSON.parse(line));
    },
  });
  const local = new McpConnection({ name: 'slash', type: 'http', url: fixture.url, headers }, { logger });
  const cross = new McpConnection(
    { name: 'cross', type: 'http', url: new URL('/cross', fixture.url).href, headers },
    { logger: capture },
  );
  t.after(async () => {
    await Promise.all([local.close(), cross.close()]);
    await handler.close();
    await fixture.close();
    await other.close();
  });
  await waitFor(() => records.some(({ event }) => event === 'mcp_connect_failed'));
  assert.equal(cross.summary().status, 'offline');
  assert.equal(received, 0);
  await waitFor(() => local.summary().status === 'online');
  assert.equal(local.summary().protocolVersion, '2026-07-28');
});

test('reconnects immediately after a legacy session returns 404, without replaying the call', {
  timeout: 5_000,
}, async (t) => {
  let expired = true;
  let attempts = 0;
  const handle = toNodeHandler({
    fetch: legacyStatelessFallback(() => {
      const server = new Server({ name: 'legacy', version: '1.0.0' }, { capabilities: { tools: {} } });
      server.setRequestHandler('tools/list', () => ({ tools: [{ name: 'check', inputSchema: { type: 'object' } }] }));
      server.setRequestHandler('tools/call', () => ({ content: [] }));
      return server;
    }),
  });
  const fixture = await listen(async (request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    let body = '';
    request.setEncoding('utf8');
    for await (const chunk of request) {
      body += chunk;
    }
    const message: unknown = JSON.parse(body);
    if (isJSONRPCRequest(message)) {
      if (message.method === 'server/discover') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32601, message: 'Method not found' },
          }),
        );
        return;
      }
      if (message.method === 'tools/call') {
        attempts += 1;
        if (expired) {
          expired = false;
          response.writeHead(404).end('Session expired');
          return;
        }
      }
    }
    await handle(request, response, message);
  });
  const connection = new McpConnection({ name: 'legacy', type: 'http', url: fixture.url }, { logger });
  t.after(async () => {
    await connection.close();
    await fixture.close();
  });
  const changes: string[] = [];
  connection.onChange(() => changes.push(connection.summary().status));
  await waitFor(() => connection.summary().status === 'online');
  assert.equal(connection.summary().protocolVersion, '2025-11-25');
  await assert.rejects(
    connection.callTool('check', {}, callOptions),
    (error) => error instanceof CallError && error.code === 'mcp_unavailable',
  );
  await waitFor(() => changes.includes('offline'), 500);
  await waitFor(() => connection.summary().status === 'online');
  assert.deepEqual(changes, ['online', 'offline', 'online']);
  assert.equal(attempts, 1);
});

test('allows more than five seconds to connect and initially list tools', { timeout: 8_000 }, async (t) => {
  const handler = createMcpHandler(() => {
    const server = new Server({ name: 'slow-start', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler('tools/list', async (_request, { mcpReq }) => {
      await delay(2_600, undefined, { signal: mcpReq.signal });
      return { tools: [] };
    });
    return server;
  });
  const handle = toNodeHandler(handler);
  const fixture = await listen((request, response) => {
    if (request.headers['mcp-method'] === 'server/discover') {
      const timer = setTimeout(() => {
        void handle(request, response);
      }, 2_600);
      response.once('close', () => clearTimeout(timer));
    } else {
      void handle(request, response);
    }
  });
  const connection = new McpConnection({ name: 'slow-start', type: 'http', url: fixture.url }, { logger });
  t.after(async () => {
    await connection.close();
    await handler.close();
    await fixture.close();
  });
  await waitFor(() => connection.summary().status === 'online', 7_000);
});

const DISCOVERY_TIMEOUT_MS = 4_000;

/** Checks that an actual daily log preserves the protocol error type and masked message. */
test('writes the HTTP discovery error type and masked message to the actual log file', {
  timeout: DISCOVERY_TIMEOUT_MS,
}, async (t: TestContext): Promise<void> => {
  const protocolCode = -32603;
  const upstreamMessage = 'Fixture could not list tools';
  const urlPart = 'xé9p';
  const encodedUrlPart = 'x%C3%A99p';
  const headerPart = 'mJ8q';
  const name = 'protocol-error';
  const logTime = '2026-12-26T00:00:00.000Z';
  const dir = await mkdtemp(join(tmpdir(), 'relay-discovery-'));
  t.after(async (): Promise<void> => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'app-2026-12-26.log');
  const capture = createLogger({
    dir,
    service: 'relay',
    level: 'debug',
    toStdout: false,
    now: (): Date => new Date(logTime),
  });
  let seenUrl: string | undefined;
  let seenHeader: string | string[] | undefined;
  const handler = createMcpHandler((): Server => {
    const server = new Server({ name, version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler('tools/list', (): never => {
      throw new ProtocolError(protocolCode, `${upstreamMessage}: ${seenUrl} ${seenHeader}`);
    });
    return server;
  });
  const handle = toNodeHandler(handler);
  const fixture = await listen((req: IncomingMessage, res: ServerResponse): void => {
    seenUrl = req.url;
    seenHeader = req.headers['x-fixture'];
    void handle(req, res);
  });
  const {
    entries: [entry],
  } = parseMcpConfig(
    JSON.stringify({
      mcpServers: {
        [name]: {
          url: `${fixture.url}?token=\${URL_TOKEN}`,
          headers: { 'X-Fixture': '${HEADER_TOKEN}' },
        },
      },
    }),
    { URL_TOKEN: urlPart, HEADER_TOKEN: headerPart },
  );
  assert.ok(entry);
  const connection = new McpConnection(entry, { logger: capture });
  t.after(async (): Promise<void> => {
    await connection.close();
    await handler.close();
    await fixture.close();
  });
  await waitFor((): boolean => existsSync(file) && readFileSync(file, 'utf8').includes('mcp_connect_failed'));
  const log = readFileSync(file, 'utf8').trim();
  const records = log.split('\n').map((line: string): Record<string, unknown> => JSON.parse(line));
  const record = records.find(({ event }: Record<string, unknown>): boolean => event === 'mcp_connect_failed');
  assert.equal(record?.message, 'Could not connect to the MCP');
  assert.deepEqual(record?.error, {
    type: 'ProtocolError',
    code: protocolCode,
    message: `${upstreamMessage}: /mcp?token=[redacted] [redacted]`,
  });
  assert.ok(seenUrl?.includes(encodedUrlPart));
  assert.ok(seenHeader === headerPart);
  for (const privateText of [urlPart, encodedUrlPart, headerPart]) {
    assert.equal(log.includes(privateText), false);
  }
});

/** Checks that transport causes keep certificate codes without accepting arbitrary text as a code. */
test('keeps certificate error codes and drops free-form text from the code field', (): void => {
  const certificateCode = 'CERT_HAS_EXPIRED';
  const certificateFailure = new TypeError('fetch failed', {
    cause: Object.assign(new Error('fixture certificate error'), { code: certificateCode }),
  });
  assert.deepEqual(mcpErrorForLog(certificateFailure), {
    type: 'TypeError',
    causes: [{ type: 'Error', code: certificateCode }],
  });

  const overlongCodeLength = 65;
  for (const code of ['CERT_HAS_EXPIRED: fixture private text', 'A'.repeat(overlongCodeLength)]) {
    const error = Object.assign(new Error('fixture transport error'), { code });
    assert.deepEqual(mcpErrorForLog(error), { type: 'Error' });
  }
});

test('an already-running probe can time out without killing a new tool call', { timeout: 5_000 }, async (t) => {
  const probeStarted = Promise.withResolvers<void>();
  const probeClosed = Promise.withResolvers<void>();
  const toolStarted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let stallNextProbe = false;
  let stalledProbeClosed = false;
  let successfulRecheck = false;
  const handler = createMcpHandler(() => {
    const server = new Server({ name: 'overlap', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler('tools/list', () => ({ tools: [{ name: 'hold', inputSchema: { type: 'object' } }] }));
    server.setRequestHandler('tools/call', async () => {
      toolStarted.resolve();
      await release.promise;
      return { content: [] };
    });
    return server;
  });
  const handle = toNodeHandler(handler);
  const fixture = await listen((request, response) => {
    if (request.headers['mcp-method'] === 'server/discover' && stallNextProbe) {
      stallNextProbe = false;
      response.once('close', () => {
        stalledProbeClosed = true;
        probeClosed.resolve();
      });
      probeStarted.resolve();
      return;
    }
    if (request.headers['mcp-method'] === 'server/discover' && stalledProbeClosed) {
      successfulRecheck = true;
    }
    void handle(request, response);
  });
  const connection = new McpConnection(
    { name: 'overlap', type: 'http', url: fixture.url },
    {
      logger,
      healthCheckIntervalMs: 80,
      healthCheckTimeoutMs: 250,
    },
  );
  t.after(async () => {
    release.resolve();
    await connection.close();
    await handler.close();
    await fixture.close();
  });
  await waitFor(() => connection.summary().status === 'online');
  stallNextProbe = true;
  await probeStarted.promise;
  const running = connection.callTool('hold', {}, callOptions).then(
    () => true,
    () => false,
  );
  await toolStarted.promise;
  await probeClosed.promise;
  assert.equal(connection.summary().status, 'online');
  assert.equal(successfulRecheck, false);
  release.resolve();
  assert.equal(await running, true);
  await waitFor(() => successfulRecheck, 500);
});
