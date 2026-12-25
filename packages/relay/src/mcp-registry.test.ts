import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CallError } from '@mcp-platform/shared';
import { Client } from '@modelcontextprotocol/client';
import pino from 'pino';
import { McpSession } from './mcp/mcp-session.ts';
import { McpRegistry } from './mcp-registry.ts';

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

function setup() {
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
    call: (tool: string, args = {}, signal = new AbortController().signal) =>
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
  const env = async (name: string) => (await call('env', { name })).content;
  assert.deepEqual(await env('TOKEN'), [{ type: 'text', text: secret }]);
  assert.deepEqual(await env('HOME'), [{ type: 'text', text: homedir() }]);
  assert.deepEqual(await env('SECRET_OF_THE_RELAY'), [{ type: 'text', text: 'not set' }]);
  assert.ok(lines.some(({ line }) => line === 'Starting with [redacted]'));
  assert.equal(JSON.stringify(lines).includes(secret), false);
  await registry.close();
  await assert.rejects(call('env', { name: 'TOKEN' }), { code: 'mcp_unavailable' });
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
