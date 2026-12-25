import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { CallError, type Launch, type PrivateAddress, sendMessage } from '@mcp-platform/shared';
import { Client, isJSONRPCRequest, parseJSONRPCMessage } from '@modelcontextprotocol/client';
import pino from 'pino';
import type { WebSocket } from 'ws';
import { McpSession } from './mcp/mcp-session.ts';
import { McpRegistry } from './mcp-registry.ts';
import { startFakeLauncher } from './testing/fake-launcher.ts';

const tool = { name: 'echo', inputSchema: { type: 'object' } };
const result = { content: [{ type: 'text', text: 'private-tool-result' }] };
const quiet = pino({ level: 'silent' });

/** Small legacy MCP: it rejects the modern probe, then answers initialize and the tool methods. */
function reply(line: string, socket: WebSocket): void {
  const request = parseJSONRPCMessage(JSON.parse(line));
  if (!isJSONRPCRequest(request)) {
    return;
  }
  const base = { jsonrpc: '2.0', id: request.id };
  let response: unknown;
  switch (request.method) {
    case 'server/discover':
      sendMessage(socket, {
        type: 'output',
        line: JSON.stringify({ ...base, error: { code: -32601, message: 'Method not found' } }),
      });
      return;
    case 'initialize':
      response = {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '1' },
      };
      break;
    case 'tools/list':
      response = { tools: [tool] };
      break;
    case 'tools/call':
      response = result;
      break;
    case 'ping':
      response = {};
      break;
    default:
      assert.fail(`Unexpected MCP method: ${request.method}`);
  }
  sendMessage(socket, { type: 'output', line: JSON.stringify({ ...base, result: response }) });
}

/** Waits for asynchronous connection updates within a short test deadline. */
async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'Expected an MCP update');
    await delay(10);
  }
}

/** Captures structured log lines without writing diagnostics to stdout. */
function capture() {
  const lines: {
    event: string;
    msg: string;
    level: number;
    line?: string;
    lastOutput?: string[];
    error?: { message: string };
  }[] = [];
  const logger = pino({ level: 'debug' }, { write: (line) => lines.push(JSON.parse(line)) });
  return { logger, lines };
}

/** Calls the fixture MCP through the same entry point as the Hub. */
function call(registry: McpRegistry, signal = new AbortController().signal) {
  return registry.callTool({
    requestId: 'test',
    mcp: 'echo',
    tool: 'echo',
    arguments: {},
    signal,
    onProgress: () => {},
  });
}

test('starts a package MCP, ignores stdout text, reports exits, recovers and forwards cancellation', {
  timeout: 6_000,
}, async (t) => {
  const { logger, lines } = capture();
  const secret = 'fixture-secret-do-not-log';
  const arg = '@example/package@1.2.3';
  const callReceived = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  let starts = 0;
  let heldId: string | number | undefined;
  let exitOnCall = false;
  let holdCall = false;
  const socketPath = await startFakeLauncher(t, (request, socket) => {
    if (request.type === 'start') {
      starts += 1;
      assert.deepEqual(request.launch, {
        mcp: 'echo',
        source: { type: 'package', command: 'npx', args: [arg] },
        env: { TOKEN: secret },
        allow: [],
      });
      sendMessage(socket, { type: 'started' });
      sendMessage(socket, { type: 'output', line: 'plain stdout' });
      return;
    }
    assert.equal(request.type, 'input');
    const message = parseJSONRPCMessage(JSON.parse(request.line));
    if ('method' in message && message.method === 'notifications/cancelled') {
      assert.equal(message.params?.requestId, heldId);
      cancelled.resolve();
    } else if (isJSONRPCRequest(message) && message.method === 'tools/call' && exitOnCall) {
      exitOnCall = false;
      for (let i = 0; i < 11; i += 1) {
        sendMessage(socket, { type: 'log', line: `diagnostic ${i}` });
      }
      sendMessage(socket, { type: 'log', line: `${secret} ${arg} ${'x'.repeat(2_100)}` });
      sendMessage(socket, { type: 'exited', exitCode: 1 });
    } else if (isJSONRPCRequest(message) && message.method === 'tools/call' && holdCall) {
      heldId = message.id;
      callReceived.resolve();
    } else {
      reply(request.line, socket);
    }
  });
  const registry = new McpRegistry(logger, () => {}, { socketPath, allowedAddresses: () => [] });
  t.after(() => registry.close());
  registry.apply([{ name: 'echo', runtime: 'container', command: 'npx', args: [arg], env: { TOKEN: secret } }]);
  await waitFor(() => registry.mcps()[0]?.status === 'online');
  assert.deepEqual(registry.mcps()[0]?.tools, [tool]);
  assert.deepEqual(await call(registry), result);
  assert.ok(lines.some((line) => line.event === 'mcp_output' && line.level === 20 && line.line === 'plain stdout'));

  exitOnCall = true;
  await assert.rejects(
    call(registry),
    (error) =>
      error instanceof CallError &&
      error.code === 'mcp_unavailable' &&
      error.cause instanceof Error &&
      /exit code 1/.test(error.cause.message),
  );
  const warning = lines.find((line) => line.event === 'mcp_disconnected');
  assert.equal(warning?.level, 40);
  assert.match(warning?.error?.message ?? '', /exit code 1/);
  assert.equal(warning?.lastOutput?.length, 10);
  assert.equal(warning?.lastOutput?.[0], 'diagnostic 2');
  assert.equal(warning?.lastOutput?.at(-1)?.length, 2_000);
  assert.equal(JSON.stringify(lines).includes(secret), false);
  assert.equal(JSON.stringify(lines).includes(arg), false);
  assert.equal(JSON.stringify(lines).includes('private-tool-result'), false);

  await waitFor(() => starts === 2 && registry.mcps()[0]?.status === 'online');
  holdCall = true;
  const abort = new AbortController();
  const calling = call(registry, abort.signal);
  await callReceived.promise;
  abort.abort('stop');
  await assert.rejects(calling, (error) => error instanceof CallError && error.code === 'cancelled');
  await cancelled.promise;
});

test('restarts an image MCP with fresh approvals and default launch fields', { timeout: 4_000 }, async (t) => {
  const launches: Launch[] = [];
  let addresses: PrivateAddress[] = [];
  const socketPath = await startFakeLauncher(t, (request, socket) => {
    if (request.type === 'start') {
      launches.push(request.launch);
      sendMessage(socket, { type: 'started' });
    } else if (request.type === 'input') {
      reply(request.line, socket);
    }
  });
  const registry = new McpRegistry(quiet, () => {}, { socketPath, allowedAddresses: () => addresses });
  t.after(() => registry.close());
  registry.apply([{ name: 'echo', image: 'example/image:1' }]);
  await waitFor(() => registry.mcps()[0]?.status === 'online');
  addresses = [{ host: 'host.docker.internal', port: 3000 }];
  registry.restart('unknown');
  registry.restart('echo');
  await waitFor(() => launches.length === 2 && registry.mcps()[0]?.status === 'online');
  const expected = { mcp: 'echo', source: { type: 'image', image: 'example/image:1', args: [] }, env: {} };
  assert.deepEqual(launches, [
    { ...expected, allow: [] },
    { ...expected, allow: addresses },
  ]);
});

test('warns for host MCPs, unsupported commands, and container entries without Launcher configuration', () => {
  const { logger, lines } = capture();
  const registry = new McpRegistry(logger, () => {}, { socketPath: 'unused', allowedAddresses: () => [] });
  registry.apply([
    { name: 'host', command: 'node', runtime: 'host' },
    { name: 'odd', command: 'node', runtime: 'container' },
  ]);
  const urlOnly = new McpRegistry(logger, () => {});
  urlOnly.apply([{ name: 'image', image: 'example' }]);
  assert.deepEqual(registry.mcps(), [
    { name: 'host', status: 'offline', protocolVersion: null, tools: [] },
    { name: 'odd', status: 'offline', protocolVersion: null, tools: [] },
  ]);
  assert.deepEqual(urlOnly.mcps(), [{ name: 'image', status: 'offline', protocolVersion: null, tools: [] }]);
  assert.deepEqual(
    lines.map(({ event, msg, level }) => [event, level, msg]),
    [
      ['mcp_not_supported', 40, 'The host runner is not paired. Run: docker compose exec relay relay runner pair'],
      [
        'mcp_not_supported',
        40,
        'Only "npx" and "uvx" can run in a container. Use an "image" entry, or "runtime": "host".',
      ],
      ['mcp_not_supported', 40, 'This version of the Relay can only use MCPs with a "url"'],
    ],
  );
});

test('classifies normalized URL destinations before starting a connection', async (t) => {
  const { logger, lines } = capture();
  const registry = new McpRegistry(logger, () => {});
  t.after(() => registry.close());
  const examples = [
    ['http://HOST.DOCKER.INTERNAL:80/mcp', 'host.docker.internal:80'],
    ['https://10.0.0.1/mcp', '10.0.0.1:443'],
    ['http://172.16.0.1:9000/mcp', '172.16.0.1:9000'],
    ['http://192.168.1.1/mcp', '192.168.1.1:80'],
    ['http://100.64.0.1/mcp', '100.64.0.1:80'],
  ];
  const refused = [
    ['http://localhost/mcp', /Relay container itself/],
    ['http://LOCALHOST./mcp', /Relay container itself/],
    ['http://127.1/mcp', /Relay container itself/],
    ['http://0.0.0.0/mcp', /reserved/],
    ['http://169.254.0.1/mcp', /link-local/i],
    ['http://224.0.0.1/mcp', /multicast/i],
    ['http://[::1]/mcp', /IPv6/],
    ['http://[2001:db8::1]/mcp', /IPv6/],
    ['http://10.0.0.1:0/mcp', /port.*65535/i],
  ] as const;
  const entries = [...examples, ...refused].map(([url], index) => ({
    name: `url-${index}`,
    url: String(url),
    type: 'http' as const,
  }));
  registry.apply(entries);
  registry.apply(structuredClone(entries));
  const warnings = lines.filter(({ level }) => level === 40);
  assert.equal(warnings.length, entries.length);
  for (const [index, [, address]] of examples.entries()) {
    const name = `url-${index}`;
    assert.equal(warnings[index]?.event, 'mcp_approval_needed');
    assert.equal(
      warnings[index]?.msg,
      `"${name}" needs an approval. Run: docker compose exec relay relay approve ${name} ${address}`,
    );
  }
  for (const [index, [, reason]] of refused.entries()) {
    assert.match(warnings[examples.length + index]?.msg ?? '', reason);
  }
  assert.deepEqual(
    registry.mcps(),
    entries.map(({ name }) => ({ name, status: 'offline', protocolVersion: null, tools: [] })),
  );
  await assert.rejects(
    registry.callTool({
      requestId: 'test',
      mcp: 'url-0',
      tool: 'echo',
      arguments: {},
      signal: new AbortController().signal,
      onProgress: () => {},
    }),
    (error) => error instanceof CallError && error.code === 'mcp_unavailable',
  );
});

test('starts a private IPv4 entry only when its effective port is approved', async (t) => {
  const connect = t.mock.method(Client.prototype, 'connect', async () => {});
  t.mock.method(Client.prototype, 'listTools', async () => ({ tools: [] }));
  const host = '10.0.0.1';
  let port = 80;
  const registry = new McpRegistry(quiet, () => {}, {
    socketPath: 'unused',
    allowedAddresses: () => [{ host, port }],
  });
  t.after(() => registry.close());
  registry.apply([{ name: 'echo', url: `https://${host}/mcp`, type: 'http' }]);
  assert.equal(registry.mcps()[0]?.status, 'offline');
  await assert.rejects(call(registry), (error) => error instanceof CallError && error.code === 'mcp_unavailable');
  assert.equal(connect.mock.callCount(), 0);

  port = 443;
  registry.restart('echo');
  await waitFor(() => registry.mcps()[0]?.status === 'online');
  assert.equal(connect.mock.callCount(), 1);
});

test('starts public IPv4 URL entries without consulting the approval store', async (t) => {
  const connect = t.mock.method(Client.prototype, 'connect', async () => {});
  t.mock.method(Client.prototype, 'listTools', async () => ({ tools: [] }));
  const registry = new McpRegistry(quiet, () => {}, {
    socketPath: 'unused',
    allowedAddresses: () => assert.fail('Public IPv4 must not consult the approval store'),
  });
  t.after(() => registry.close());
  registry.apply([
    { name: 'public', url: 'https://8.8.8.8/mcp', type: 'http' },
    { name: 'outside-private', url: 'http://100.128.0.1/mcp', type: 'http' },
  ]);
  await waitFor(() => registry.mcps().every(({ status }) => status === 'online'));
  assert.equal(connect.mock.callCount(), 2);
});

test('passes the matching time budget to the SDK for both connect and initial tools/list', async (t) => {
  const budgets: number[] = [];
  t.mock.method(Client.prototype, 'connect', async (...[, options]: Parameters<Client['connect']>) => {
    budgets.push(options?.timeout ?? 0);
  });
  t.mock.method(Client.prototype, 'listTools', async (...[, options]: Parameters<Client['listTools']>) => {
    budgets.push(options?.timeout ?? 0);
    return { tools: [] };
  });
  const options = { healthCheckIntervalMs: 30_000, healthCheckTimeoutMs: 1_000, onToolsChanged: () => {} };
  const url = new McpSession({ name: 'url', type: 'http', url: 'http://localhost/mcp' }, options);
  const container = new McpSession(
    {
      name: 'image',
      socketPath: 'unused',
      launch: { mcp: 'image', source: { type: 'image', image: 'example', args: [] }, env: {}, allow: [] },
    },
    options,
  );
  t.after(() => Promise.all([url.close(), container.close()]));
  await url.connect();
  await container.connect();
  assert.deepEqual(budgets, [30_000, 30_000, 300_000, 300_000]);
});

test('redacts Launcher startup failures and preserves the last startup output', { timeout: 4_000 }, async (t) => {
  const { logger, lines } = capture();
  const secret = 'fixture-startup-secret';
  const socketPath = await startFakeLauncher(t, (request, socket) => {
    assert.equal(request.type, 'start');
    assert.deepEqual(request.launch.source, { type: 'package', command: 'uvx', args: ['demo@latest'] });
    sendMessage(socket, { type: 'log', line: 'Downloading the package' });
    sendMessage(socket, { type: 'failed', message: `Download failed (${secret})` });
  });
  const registry = new McpRegistry(logger, () => {}, { socketPath, allowedAddresses: () => [] });
  t.after(() => registry.close());
  registry.apply([
    { name: 'echo', command: 'uvx', runtime: 'container', args: ['demo@latest'], env: { TOKEN: secret } },
  ]);
  await waitFor(() => lines.some((line) => line.event === 'mcp_connect_failed'));
  const warning = lines.find((line) => line.event === 'mcp_connect_failed');
  assert.equal(warning?.level, 40);
  assert.match(warning?.error?.message ?? '', /Download failed \(\[redacted]\)/);
  assert.deepEqual(warning?.lastOutput, ['Downloading the package']);
  assert.equal(JSON.stringify(lines).includes(secret), false);
  assert.equal(registry.mcps()[0]?.status, 'offline');
});
