import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import type { OutgoingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Hub, HubOptions } from '@exposemcp/hub/hub.ts';
import { createHub } from '@exposemcp/hub/hub.ts';
import type { HubPaths } from '@exposemcp/hub/paths.ts';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { type SetupInput, setUpHub } from '@exposemcp/hub/setup/set-up-hub.ts';
import {
  HubConnection,
  type HubConnectionOptions,
  type ToolCall,
} from '@exposemcp/relay/hub-connection/hub-connection.ts';
import { createKeyPair, createLogger, type McpSummary, type ToolResult } from '@exposemcp/shared';
import type { HTTPMethods } from 'fastify';
import type { Cookie } from 'light-my-request';
import pino from 'pino';
import type { FakeWorkOs } from './fake-workos.ts';
import { startFakeWorkOs } from './fake-workos.ts';
import { HubTokens } from './oauth-browser.ts';

type TestJson = ReturnType<typeof JSON.parse>;

type TestRequest = (method: HTTPMethods, path: string, options?: Inject) => Promise<TestHttpResponse>;

interface TestHttpResponse {
  status: number;
  headers: OutgoingHttpHeaders;
  cookies: Cookie[];
  body: TestJson;
}

interface TestRelay {
  id: TestJson;
  relay: HubConnection;
  /** Replaces the Relay fixture's MCP inventory and sends the new report to the Hub. */
  report: (next: McpSummary[]) => void;
}

interface TestExposedMcp {
  id: string;
  url: string;
  hostname: string;
}

interface TestHub {
  restartAfter: (offline: () => Promise<void>) => Promise<void>;
  readonly tokens: HubTokens;
  hub: Hub;
  paths: HubPaths;
  url: string;
  events: Record<string, TestJson>[];
  workos: FakeWorkOs;
  owner: TestRequest;
  visitor: TestRequest;
  logIn: () => Promise<TestHttpResponse>;
  connectRelay: (
    name: string,
    mcps: McpSummary[],
    callTool?: (call: ToolCall) => Promise<ToolResult>,
    management?: Pick<HubConnectionOptions, 'manage' | 'managementLevel'>,
  ) => Promise<TestRelay>;
  expose: (name: string, hostname?: string) => Promise<TestExposedMcp>;
  mcp: (hostname: string, token: string | null, method: string, params?: object) => Promise<TestHttpResponse>;
}

/** Polls a sync or async condition and throws when its retry budget is exhausted. */
export async function waitFor(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await condition()) {
      return;
    }
    await sleep(10);
  }
  throw new Error('The condition was not true within 5 seconds');
}

/** Builds an online MCP report with a fixed protocol version and empty object schemas for the named tools. */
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

export interface TestHubOptions {
  setupInput?: (publicUrl: string) => Promise<SetupInput>;
  restoredPaths?: HubPaths;
  cloudflareUrl?: string;
  writeAppLogs?: boolean;
  onPublicRoute?: HubOptions['onPublicRoute'];
  consolePage?: HubOptions['consolePage'];
}

/** A complete Hub with a fake WorkOS, already set up. Its Relays use the real connection code. */
export async function startTestHub(
  t: TestContext,
  { cloudflareUrl, writeAppLogs = false, onPublicRoute, consolePage, restoredPaths, setupInput }: TestHubOptions = {},
): Promise<TestHub> {
  const dir = restoredPaths ? undefined : await mkdtemp(join(tmpdir(), 'hub-'));
  const paths = restoredPaths ?? hubPaths(dir!);
  await mkdir(paths.logs, { recursive: true });

  const workos = await startFakeWorkOs(t);
  const events: Record<string, TestJson>[] = [];
  const logger = writeAppLogs
    ? createLogger({ service: 'hub', dir: paths.logs, toStdout: false, level: 'debug' })
    : pino(
        { level: 'debug', serializers: { error: pino.stdSerializers.errWithCause } },
        { write: (line: string): undefined => void events.push(JSON.parse(line)) },
      );

  const hubOptions: HubOptions = {
    paths,
    logger,
    workosApi: workos.api,
    onPublicRoute,
    consolePage,
    ...(cloudflareUrl && { cloudflareUrl }),
  };

  let hub = await createHub(hubOptions);
  let stopped = false;

  const relays: HubConnection[] = [];
  t.after(async () => {
    for (const relay of relays) {
      relay.close();
    }

    if (!stopped) {
      await hub.close();
    }

    if (dir) {
      await rm(dir, { recursive: true });
    }
  });

  await hub.publicServer.listen({ port: 0, host: '127.0.0.1' });
  const { port } = hub.publicServer.server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  const input = setupInput
    ? await setupInput(url)
    : { publicUrl: url, ownerEmail: 'owner@example.com', workos: workos.settings };
  await setUpHub(paths, input, workos.api);

  /** Builds a request function for either Hub listener that returns parsed JSON when present. */
  const inject =
    (server: 'publicServer' | 'ownerServer'): TestRequest =>
    async (method: HTTPMethods, path: string, { headers = {}, body }: Inject = {}) => {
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
        body: isJson && method !== 'HEAD' ? response.json() : response.body,
      };
    };

  const owner = inject('ownerServer');
  const visitor = inject('publicServer');
  let tokens: HubTokens | undefined;

  const fixture: TestHub = {
    /** Keeps the registered callback port and stored settings across an offline command. */
    restartAfter: async (offline): Promise<void> => {
      await hub.close();
      stopped = true;

      await offline();

      hub = await createHub(hubOptions);
      stopped = false;
      fixture.hub = hub;
      tokens = undefined;

      await hub.publicServer.listen({ port, host: '127.0.0.1' });
    },
    /** Creates one set of OAuth clients per Hub. */
    get tokens(): HubTokens {
      tokens ??= new HubTokens(fixture);
      return tokens;
    },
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
    logIn: async (): Promise<TestHttpResponse> => {
      const started = await visitor('GET', '/auth/login');
      const state = new URL(String(started.headers.location)).searchParams.get('state');
      const cookie = started.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ');
      return visitor('GET', `/auth/callback?code=good&state=${state}`, { headers: { cookie } });
    },
    /** Pairs and connects a Relay that offers these MCPs. */
    connectRelay: async (
      name: string,
      mcps: McpSummary[],
      callTool?: (call: ToolCall) => Promise<ToolResult>,
      management?: Pick<HubConnectionOptions, 'manage' | 'managementLevel'>,
    ): Promise<TestRelay> => {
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
        onHubKeyChange: async (): Promise<void> => {},
        mcps: (): McpSummary[] => current.mcps,
        managementLevel: () => 'off',
        manage: async () => ({ status: 'refused' as const, code: 'not_allowed' as const }),
        ...management,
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
        report: (next: McpSummary[]): void => {
          current.mcps = next;
          relay.sendMcps();
        },
      };
    },
    /** Exposes an MCP and returns it. */
    expose: async (name: string, hostname: string = `mcp-${name}.example.com`): Promise<TestExposedMcp> => {
      const { items } = (await owner('GET', '/api/v1/mcps')).body;
      const { id } = items.find((mcp: { name: string }) => mcp.name === name);
      return (await owner('PATCH', `/api/v1/mcps/${id}`, { body: { exposed: true, hostname } })).body as TestExposedMcp;
    },
    /** One MCP request on the hostname of an MCP. */
    mcp: async (
      hostname: string,
      token: string | null,
      method: string,
      params: object = {},
    ): Promise<TestHttpResponse> => {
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

  return fixture;
}
