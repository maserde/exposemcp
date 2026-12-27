import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { type TestContext, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseMcpConfig } from '@exposemcp/relay/config/parse-mcp-config.ts';
import { McpConnection } from '@exposemcp/relay/mcp/mcp-connection.ts';
import { McpSession } from '@exposemcp/relay/mcp/mcp-session.ts';
import type { ToolResult } from '@exposemcp/shared';
import { CallError } from '@exposemcp/shared';
import { Client } from '@modelcontextprotocol/client';
import pino from 'pino';
import { McpRegistry } from './mcp-registry.ts';

interface RegistryEvent {
  event: string;
  level: number;
  line?: string;
  lastOutput?: string[];
  error?: Pick<Error, 'message'>;
}
interface RegistryFixture {
  lines: RegistryEvent[];
  registry: McpRegistry;
  online: () => boolean;
  call: (tool: string, args?: Record<string, unknown>, signal?: AbortSignal) => Promise<ToolResult>;
}

const server = fileURLToPath(new URL('./testing/stdio-mcp.ts', import.meta.url));
const secret = 'fixture-secret-do-not-log';
const entry = { name: 'stdio', command: process.execPath, args: [server], env: { TOKEN: secret } };

/** Waits for asynchronous connection updates within a short test deadline. */
async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'Expected an MCP update');
    await delay(10);
  }
}

function setup(): RegistryFixture {
  const lines: {
    event: string;
    level: number;
    line?: string;
    lastOutput?: string[];
    error?: { message: string };
  }[] = [];
  const logger = pino({ level: 'debug' }, { write: (line) => void lines.push(JSON.parse(line)) });
  const registry = new McpRegistry(logger, () => {});
  return {
    lines,
    registry,
    online: () => registry.mcps()[0]?.status === 'online',
    /** Calls the MCP through the same entry point as the Hub. */
    call: (tool: string, args: Record<string, unknown> = {}, signal = new AbortController().signal) =>
      registry.callTool({ requestId: 'test', mcp: 'stdio', tool, arguments: args, signal, onProgress: () => {} }),
  };
}

test('starts a command MCP as a normal program and stops it with the Relay', async (t) => {
  const { registry, lines, online, call } = setup();
  t.after(() => registry.close());
  process.env.SECRET_OF_THE_RELAY = 'x';
  t.after(() => delete process.env.SECRET_OF_THE_RELAY);
  registry.apply([entry]);
  await waitFor(online);
  const env = async (name: string): Promise<ToolResult['content']> => (await call('env', { name })).content;
  assert.deepEqual(await env('TOKEN'), [{ type: 'text', text: secret }]);
  assert.deepEqual(await env('HOME'), [{ type: 'text', text: homedir() }]);
  assert.deepEqual(await env('SECRET_OF_THE_RELAY'), [{ type: 'text', text: 'not set' }]);
  assert.ok(lines.some(({ line }) => line === 'Starting with [redacted]'));
  assert.equal(JSON.stringify(lines).includes(secret), false);
  await registry.close();
  await assert.rejects(call('env', { name: 'TOKEN' }), { code: 'mcp_unavailable' });
});

/** Checks that the short resolved value does not appear in debug output or retained diagnostics. */
test('masks a four-character variable in stdio output and disconnect logs', async (t: TestContext): Promise<void> => {
  const token = 'pQ7x';
  const maskedOutput = 'Starting with [redacted]';
  const { registry, lines, online, call } = setup();
  t.after((): Promise<void> => registry.close());
  const { entries } = parseMcpConfig(
    JSON.stringify({
      mcpServers: {
        stdio: {
          command: process.execPath,
          args: [server],
          env: { TOKEN: '${TOKEN}' },
        },
      },
    }),
    { TOKEN: token },
  );
  registry.apply(entries);
  await waitFor(online);
  await waitFor((): boolean =>
    lines.some(({ line }: (typeof lines)[number]): boolean => line?.startsWith('Starting with ') ?? false),
  );
  await assert.rejects(call('exit'), { code: 'mcp_unavailable' });
  await waitFor((): boolean =>
    lines.some(({ event }: (typeof lines)[number]): boolean => event === 'mcp_disconnected'),
  );
  assert.equal(JSON.stringify(lines).includes(token), false);
  assert.ok(lines.some(({ line }: (typeof lines)[number]): boolean => line === maskedOutput));
  assert.ok(
    lines.some(({ lastOutput }: (typeof lines)[number]): boolean => lastOutput?.includes(maskedOutput) ?? false),
  );
});

test('reports a stopped MCP with its last output, starts it again, and forwards a cancel', async (t) => {
  const { registry, lines, online, call } = setup();
  t.after(() => registry.close());
  registry.apply([entry]);
  await waitFor(online);
  await assert.rejects(call('exit'), (error) => error instanceof CallError && error.code === 'mcp_unavailable');
  await waitFor(() => lines.some(({ event }) => event === 'mcp_disconnected'));
  const warning = lines.find(({ event }) => event === 'mcp_disconnected');
  assert.match(warning?.error?.message ?? '', /process stopped/);
  assert.equal(warning?.lastOutput?.at(-1), 'Stopping on purpose');
  await waitFor(online);

  const abort = new AbortController();
  const calling = call('hold', {}, abort.signal);
  setTimeout(() => abort.abort('stop'), 100);
  await assert.rejects(calling, { code: 'cancelled' });
  await waitFor(() => lines.some(({ line }) => line?.startsWith('Cancelled')));
});

test('connects to an older MCP that never answers the question for its version', async (t) => {
  const { registry, online } = setup();
  t.after(() => registry.close());
  registry.apply([{ ...entry, args: [server, '--silent'] }]);
  await waitFor(online);
  assert.equal(registry.mcps()[0]?.protocolVersion, '2025-11-25');
});

test('reports a command that does not exist, and an unknown MCP', async (t) => {
  const { registry, lines, call } = setup();
  t.after(() => registry.close());
  registry.apply([{ name: 'missing', command: 'no-such-program' }]);
  await waitFor(() => lines.some(({ event }) => event === 'mcp_connect_failed'));
  const warning = lines.find(({ event }) => event === 'mcp_connect_failed');
  assert.equal(warning?.level, 40);
  assert.match(warning?.error?.message ?? '', /no-such-program ENOENT/);
  assert.deepEqual(registry.mcps(), [{ name: 'missing', status: 'offline', protocolVersion: null, tools: [] }]);
  await assert.rejects(call('env'), { code: 'mcp_not_found' });
});

/** Checks that removing an MCP emits real shutdown stack frames without the private message. */
test('logs safe stack frames when an MCP fails to stop', async (t: TestContext): Promise<void> => {
  const privateMessage = 'fixture private stop message';
  const fakeFrame = 'fixturePrivateStopFrame';
  const { registry, lines } = setup();
  t.after((): Promise<void> => registry.close());
  const close = McpConnection.prototype.close;
  t.mock.method(McpConnection.prototype, 'close', async function (this: McpConnection): Promise<void> {
    await close.call(this);
    throw new Error(`${privateMessage}\n    at ${fakeFrame} (fixture.ts:1:2)`);
  });
  registry.apply([entry]);
  registry.apply([]);
  await waitFor((): boolean => lines.some(({ event }: (typeof lines)[number]): boolean => event === 'mcp_stop_failed'));
  const serialized = JSON.stringify(lines);
  assert.match(serialized, /at .*mcp-registry\.test\.ts:\d+:\d+/);
  assert.equal(serialized.includes(privateMessage), false);
  assert.equal(serialized.includes(fakeFrame), false);
});

test('gives a command MCP more time than a URL, because it may download a package first', async (t) => {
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
  const command = new McpSession(entry, options);
  t.after(() => Promise.all([url.close(), command.close()]));
  await url.connect();
  await command.connect();
  assert.deepEqual(budgets, [30_000, 30_000, 300_000, 300_000]);
});
