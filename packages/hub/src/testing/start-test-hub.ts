import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createKeyPair, createLogger, type McpSummary, type ToolResult } from '@exposemcp/shared';
import pino from 'pino';
import { HubConnection, type ToolCall } from '../../../relay/src/hub-connection/hub-connection.ts';
import { createHub } from '../hub.ts';
import { hubPaths } from '../paths.ts';
import { setUpHub } from '../setup/set-up-hub.ts';
import { startFakeWorkOs } from './fake-workos.ts';

export async function waitFor(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await condition()) {
      return;
    }
    await sleep(10);
  }
  throw new Error('The condition was not true within 5 seconds');
}

export const online = (name: string, toolNames: string[]): McpSummary => ({
  name,
  status: 'online',
  protocolVersion: '2026-07-28',
  tools: toolNames.map((tool) => ({ name: tool, inputSchema: { type: 'object' as const } })),
});

interface Inject {
  headers?: Record<string, string>;
  body?: object;
}

interface TestHubOptions {
  cloudflareUrl?: string;
  writeAppLogs?: boolean;
}

/** A complete Hub with a fake WorkOS, already set up. Its Relays use the real connection code. */
export async function startTestHub(t: TestContext, { cloudflareUrl, writeAppLogs = false }: TestHubOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'hub-'));
  const paths = hubPaths(dir);
  await mkdir(paths.logs);
  const workos = await startFakeWorkOs(t);
  const events: Record<string, any>[] = [];
  const logger = writeAppLogs
    ? createLogger({ service: 'hub', dir: paths.logs, toStdout: false, level: 'debug' })
    : pino(
        { level: 'debug', serializers: { error: pino.stdSerializers.errWithCause } },
        { write: (line: string) => void events.push(JSON.parse(line)) },
      );
  const hub = await createHub({ paths, logger, workosApi: workos.api, ...(cloudflareUrl && { cloudflareUrl }) });
  const relays: HubConnection[] = [];
  t.after(async () => {
    for (const relay of relays) {
      relay.close();
    }
    await hub.close();
    await rm(dir, { recursive: true });
  });
  await hub.publicServer.listen({ port: 0, host: '127.0.0.1' });
  const { port } = hub.publicServer.server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  await setUpHub(paths, { publicUrl: url, ownerEmail: 'owner@example.com', workos: workos.settings }, workos.api);

  const inject =
    (server: 'publicServer' | 'ownerServer') =>
    async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, { headers = {}, body }: Inject = {}) => {
      const response = await hub[server].inject({
        method,
        url: path,
        headers: { host: `127.0.0.1:${port}`, ...headers },
        ...(body && { payload: body }),
      });
      const isJson = response.headers['content-type']?.toString().includes('json');
      return {
        status: response.statusCode,
        headers: response.headers,
        cookies: response.cookies,
        body: isJson ? response.json() : response.body,
      };
    };
  const owner = inject('ownerServer');
  const visitor = inject('publicServer');

  return {
    hub,
    paths,
    url,
    events,
    workos,
    /** Requests through the local socket, as the CLI sends them. */
    owner,
    /** Requests from the internet. */
    visitor,
    /** The first login connects the account of the fake WorkOS to the Hub. */
    logIn: async () => {
      const started = await visitor('GET', '/auth/login');
      const state = new URL(String(started.headers.location)).searchParams.get('state');
      const cookie = started.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ');
      return visitor('GET', `/auth/callback?code=good&state=${state}`, { headers: { cookie } });
    },
    /** Pairs and connects a Relay that offers these MCPs. */
    connectRelay: async (name: string, mcps: McpSummary[], callTool?: (call: ToolCall) => Promise<ToolResult>) => {
      const { id } = (await owner('POST', '/api/v1/relays', { body: { name } })).body;
      const { token } = (await owner('POST', `/api/v1/relays/${id}/pairing-tokens`)).body;
      const keyPair = await createKeyPair();
      const paired = await visitor('POST', '/api/v1/pairings', { body: { token, publicKey: keyPair.publicKey } });
      const current = { mcps };
      const relay = new HubConnection({
        url: `${url.replace('http', 'ws')}/api/v1/relay-connection`,
        relayId: id,
        keyPair,
        hubPublicKey: paired.body.hubPublicKey,
        onHubKeyChange: async () => {},
        mcps: () => current.mcps,
        callTool: callTool ?? (async ({ tool }) => ({ content: [{ type: 'text', text: `ran ${tool}` }] })),
        logger: pino({ level: 'silent' }),
      });
      relays.push(relay);
      relay.start();
      await waitFor(async () => {
        const { items } = (await owner('GET', '/api/v1/mcps')).body;
        return items.filter((mcp: { relayId: string }) => mcp.relayId === id).length === mcps.length;
      });
      return {
        id,
        relay,
        report: (next: McpSummary[]) => {
          current.mcps = next;
          relay.sendMcps();
        },
      };
    },
    /** Exposes an MCP and returns it. */
    expose: async (name: string, hostname = `mcp-${name}.example.com`) => {
      const { items } = (await owner('GET', '/api/v1/mcps')).body;
      const { id } = items.find((mcp: { name: string }) => mcp.name === name);
      return (await owner('PATCH', `/api/v1/mcps/${id}`, { body: { exposed: true, hostname } })).body as {
        id: string;
        url: string;
        hostname: string;
      };
    },
    /** One MCP request on the hostname of an MCP. */
    mcp: async (hostname: string, token: string | null, method: string, params: object = {}) => {
      const response = await visitor('POST', '/mcp', {
        headers: {
          host: hostname,
          accept: 'application/json, text/event-stream',
          ...(token && { authorization: `Bearer ${token}` }),
        },
        body: { jsonrpc: '2.0', id: 1, method, params },
      });
      const data = typeof response.body === 'string' && /^data: ({.*})$/m.exec(response.body)?.[1];
      return { ...response, body: data ? JSON.parse(data) : response.body };
    },
  };
}
