import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DUMMY_FAILURE_MESSAGE, startDummyMcp } from '@exposemcp/dummy-mcp';
import { CallError, type CallErrorCode } from '@exposemcp/shared';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import pino, { type Logger } from 'pino';
import { McpConnection } from './mcp-connection.ts';

interface CapturedEvent {
  event: string;
  level: number;
}

interface CapturedEvents {
  logger: Logger;
  events: CapturedEvent[];
}

const quiet = pino({ level: 'silent' });
const noProgress = (): void => {};

/** Poll local state with a bounded deadline. */
async function waitFor(check: () => boolean | undefined): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!check()) {
    assert.ok(performance.now() < deadline, 'Timed out waiting for MCP state.');
    await delay(15);
  }
}

/** Reserve and release a port before testing a not-yet-started MCP. */
async function vacantPort(): Promise<number> {
  const server = createServer();
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  const closed = once(server, 'close');
  server.close();
  await closed;
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

/** Capture connection events without capturing tool requests or responses. */
function captureEvents(): CapturedEvents {
  const events: { event: string; level: number }[] = [];
  const logger = pino(
    { level: 'debug' },
    {
      write(line: string): void {
        events.push(JSON.parse(line));
      },
    },
  );
  return { logger, events };
}

/** Check that the platform error has a stable code and preserves its cause. */
function hasCode(code: CallErrorCode): (error: unknown) => boolean {
  return (error) => error instanceof CallError && error.code === code && error.cause !== undefined;
}

test('lists and calls tools, preserves tool errors, and receives progress in order', { timeout: 7_000 }, async (t) => {
  const dummy = await startDummyMcp({ port: 0 });
  t.after(() => dummy.close());
  const connection = new McpConnection({ name: 'dummy', url: dummy.url, type: 'http' }, { logger: quiet });
  t.after(() => connection.close());
  const changes: string[] = [];
  connection.onChange(() => changes.push(connection.summary().status));
  assert.deepEqual(connection.summary(), { name: 'dummy', status: 'offline', protocolVersion: null, tools: [] });
  await waitFor(() => connection.summary().status === 'online');
  assert.equal(connection.summary().protocolVersion, '2026-07-28');
  assert.deepEqual(
    connection
      .summary()
      .tools.map(({ name }) => name)
      .sort(),
    ['echo', 'fail', 'large', 'silent', 'slow'],
  );
  const signal = new AbortController().signal;
  const options = { signal, onProgress: noProgress };
  const echo = await connection.callTool('echo', { text: 'dummy-input' }, options);
  assert.ok(echo.content.some(({ type, text }) => type === 'text' && text === 'dummy-input'));
  const failed = await connection.callTool('fail', {}, options);
  assert.equal(failed.isError, true);
  assert.ok(failed.content.some(({ type, text }) => type === 'text' && text === DUMMY_FAILURE_MESSAGE));
  const seen: number[] = [];
  await connection.callTool(
    'slow',
    { steps: 3, delayMs: 10 },
    {
      signal,
      onProgress: ({ progress, total }) => {
        assert.equal(total, 3);
        seen.push(progress);
      },
    },
  );
  assert.deepEqual(seen, [1, 2, 3]);
  const silent = await connection.callTool(
    'silent',
    { durationMs: 30 },
    {
      signal,
      onProgress: () => assert.fail('The silent tool sent progress.'),
    },
  );
  assert.notEqual(silent.isError, true);
  const large = await connection.callTool('large', { bytes: 4_096 }, options);
  assert.ok(large.content.some(({ text }) => typeof text === 'string' && Buffer.byteLength(text) === 4_096));
  assert.deepEqual(changes, ['online']);
});

test('aborting after progress actually stops the remote slow tool', { timeout: 7_000 }, async (t) => {
  const dummy = await startDummyMcp({ port: 0 });
  t.after(() => dummy.close());
  const connection = new McpConnection({ name: 'cancel', url: dummy.url, type: 'http' }, { logger: quiet });
  t.after(() => connection.close());
  await waitFor(() => connection.summary().status === 'online');
  const controller = new AbortController();
  const seen: number[] = [];
  await assert.rejects(
    connection.callTool(
      'slow',
      { steps: 100, delayMs: 20 },
      {
        signal: controller.signal,
        onProgress: ({ progress }) => {
          seen.push(progress);
          controller.abort();
        },
      },
    ),
    hasCode('cancelled'),
  );
  await waitFor(() => dummy.wasCancelled());
  assert.deepEqual(seen, [1]);
  assert.equal(connection.summary().status, 'online');
});

test('returns an offline error and reconnects when the MCP starts later', { timeout: 7_000 }, async (t) => {
  const port = await vacantPort();
  const { logger, events } = captureEvents();
  const connection = new McpConnection({ name: 'late', url: `http://127.0.0.1:${port}/mcp`, type: 'http' }, { logger });
  t.after(() => connection.close());
  await assert.rejects(
    connection.callTool(
      'echo',
      {},
      {
        signal: new AbortController().signal,
        onProgress: noProgress,
      },
    ),
    hasCode('mcp_unavailable'),
  );
  await waitFor(() => events.some(({ event }) => event === 'mcp_connect_failed'));
  assert.equal(events.find(({ event }) => event === 'mcp_connect_failed')?.level, 40);
  const dummy = await startDummyMcp({ port });
  t.after(() => dummy.close());
  await waitFor(() => connection.summary().status === 'online');
  assert.ok(events.some(({ event }) => event === 'mcp_connected'));
});

test('reports a stopped MCP, fails an in-flight tool once, and reconnects when it returns', {
  timeout: 8_000,
}, async (t) => {
  const dummy = await startDummyMcp({ port: 0 });
  t.after(() => dummy.close());
  const { logger, events } = captureEvents();
  const connection = new McpConnection({ name: 'restart', url: dummy.url, type: 'http' }, { logger });
  t.after(() => connection.close());
  await waitFor(() => connection.summary().status === 'online');
  const stopped = Promise.withResolvers<void>();
  await assert.rejects(
    connection.callTool(
      'slow',
      { steps: 100, delayMs: 20 },
      {
        signal: new AbortController().signal,
        onProgress(): void {
          void dummy.close().then(stopped.resolve, stopped.reject);
        },
      },
    ),
    hasCode('mcp_unavailable'),
  );
  await stopped.promise;
  await waitFor(() => connection.summary().status === 'offline');
  assert.ok(events.some(({ event }) => event === 'mcp_disconnected'));
  const restarted = await startDummyMcp({ port: Number(new URL(dummy.url).port) });
  t.after(() => restarted.close());
  await waitFor(() => connection.summary().status === 'online');
});

test('close cancels a scheduled retry and logs repeated failures at debug', { timeout: 8_000 }, async (t) => {
  const port = await vacantPort();
  const { logger, events } = captureEvents();
  const connection = new McpConnection(
    { name: 'close', url: `http://127.0.0.1:${port}/mcp`, type: 'http' },
    { logger },
  );
  t.after(() => connection.close());
  await waitFor(() => events.filter(({ event }) => event === 'mcp_connect_failed').length >= 2);
  assert.deepEqual(
    events.map(({ event, level }) => [event, level]),
    [
      ['mcp_connecting', 30],
      ['mcp_connect_failed', 40],
      ['mcp_connecting', 20],
      ['mcp_connect_failed', 20],
    ],
  );
  await connection.close();
  const responder = createServer((_request, response) => {
    requests += 1;
    response.writeHead(503).end();
  });
  let requests = 0;
  const listening = once(responder, 'listening');
  responder.listen(port, '127.0.0.1');
  await listening;
  t.after(() => {
    responder.close();
    responder.closeAllConnections();
  });
  await delay(2_550);
  assert.equal(requests, 0);
  assert.equal(connection.summary().status, 'offline');
});

test('the dummy also serves the legacy 2025-11-25 handshake and tool calls', { timeout: 5_000 }, async (t) => {
  const dummy = await startDummyMcp({ port: 0 });
  t.after(() => dummy.close());
  const client = new Client(
    { name: 'legacy-fixture', version: '1.0.0' },
    {
      supportedProtocolVersions: ['2025-11-25'],
      logger: {},
    },
  );
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(dummy.url)));
  assert.equal(client.getNegotiatedProtocolVersion(), '2025-11-25');
  assert.equal((await client.listTools()).tools.length, 5);
  const result = await client.callTool({ name: 'echo', arguments: { text: 'legacy-fixture' } });
  assert.ok(result.content.some((item) => item.type === 'text' && item.text === 'legacy-fixture'));
});
