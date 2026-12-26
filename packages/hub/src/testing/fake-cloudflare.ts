import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';

interface FakeCloudflareZone {
  id: string;
  name: string;
  account: { id: string };
}

interface FakeCloudflare {
  state: FakeCloudflareState;
  baseUrl: string;
}

interface FakeCloudflareState {
  zones: FakeCloudflareZone[];
  tunnels: FakeTunnel[];
  records: FakeRecord[];
  configurations: Map<string, FakeConfiguration>;
  requests: Request[];
  failNext: (Request & { status: number }) | null;
}

export const API_TOKEN = 'fake-cloudflare-api-token';
export const TUNNEL_TOKEN = 'fake-cloudflare-tunnel-token';

interface FakeTunnel {
  id: string;
  name: string;
  deleted_at: string | null;
  config_src?: 'local' | 'cloudflare';
}

interface FakeRecord {
  id: string;
  name: string;
  type: string;
  content: string;
  proxied?: boolean;
  ttl?: number;
  comment?: string;
}

interface FakeConfiguration {
  ingress?: { service: string; hostname?: string }[];
}

interface Request {
  method: string;
  path: string;
}

/** Starts a loopback server that mimics the Cloudflare API v4 calls used by the Hub. */
export async function startFakeCloudflare(t: TestContext): Promise<FakeCloudflare> {
  const state = {
    zones: [] as { id: string; name: string; account: { id: string } }[],
    tunnels: [] as FakeTunnel[],
    records: [] as FakeRecord[],
    configurations: new Map<string, FakeConfiguration>(),
    requests: [] as Request[],
    failNext: null as (Request & { status: number }) | null,
  };
  let nextTunnelId = 1;
  let nextRecordId = 1;

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const { pathname: path, searchParams } = url;
    const method = request.method ?? '';
    state.requests.push({ method, path });
    if (request.headers.authorization !== `Bearer ${API_TOKEN}`) {
      return fail(response, 401, 'Unauthorized');
    }
    const failure = state.failNext;
    if (failure?.method === method && failure.path === path) {
      state.failNext = null;
      return fail(response, failure.status, 'Injected Cloudflare failure');
    }

    try {
      if (method === 'GET' && path === '/client/v4/zones') {
        const name = searchParams.get('name');
        return sendPage(
          response,
          url,
          state.zones.filter((zone) => name === null || zone.name === name),
        );
      }

      const tunnelRoute = /^\/client\/v4\/accounts\/[^/]+\/cfd_tunnel(?:\/([^/]+)(?:\/(configurations|token))?)?$/.exec(
        path,
      );
      if (tunnelRoute) {
        const [, id, action] = tunnelRoute;
        if (!id && method === 'GET') {
          // Return loose results so tests exercise the adapter's exact-name and deletion checks.
          const name = searchParams.get('name');
          return sendPage(
            response,
            url,
            state.tunnels.filter((tunnel) => name === null || tunnel.name.includes(name)),
          );
        }
        if (!id && method === 'POST') {
          const { name, config_src } = await readBody<Pick<FakeTunnel, 'name' | 'config_src'>>(request);
          const tunnel = { id: `tunnel_${nextTunnelId++}`, name, config_src, deleted_at: null };
          state.tunnels.push(tunnel);
          return send(response, tunnel);
        }
        const tunnel = state.tunnels.find((item) => item.id === id && item.deleted_at === null);
        if (!tunnel) {
          return fail(response, 404, 'Tunnel not found');
        }
        if (action === 'configurations') {
          if (method === 'PUT') {
            const { config } = await readBody<{ config: FakeConfiguration }>(request);
            state.configurations.set(tunnel.id, config);
            return send(response, { config });
          }
          if (method === 'GET') {
            const config = state.configurations.get(tunnel.id);
            return config ? send(response, { config }) : fail(response, 404, 'Configuration not found');
          }
        }
        if (action === 'token' && method === 'GET') {
          return send(response, TUNNEL_TOKEN);
        }
        if (!action && method === 'DELETE') {
          tunnel.deleted_at = new Date().toISOString();
          return send(response, tunnel);
        }
      }

      const dnsRoute = /^\/client\/v4\/zones\/[^/]+\/dns_records(?:\/([^/]+))?$/.exec(path);
      if (dnsRoute) {
        const [, id] = dnsRoute;
        if (!id && method === 'GET') {
          const name = searchParams.get('name.exact');
          return sendPage(
            response,
            url,
            state.records.filter((record) => name === null || record.name === name),
          );
        }
        if (!id && method === 'POST') {
          const body = await readBody<Omit<FakeRecord, 'id'>>(request);
          if (
            body.type === 'CNAME' &&
            state.records.some(
              (record) =>
                record.name === body.name && (record.type === 'A' || record.type === 'AAAA' || record.type === 'CNAME'),
            )
          ) {
            return fail(response, 400, 'An A, AAAA, or CNAME record with that name already exists', 81053);
          }
          const record = { ...body, id: `dns_${nextRecordId++}` };
          state.records.push(record);
          return send(response, record);
        }
        if (id && method === 'DELETE') {
          const index = state.records.findIndex((record) => record.id === id);
          if (index === -1) {
            return fail(response, 404, 'DNS record not found');
          }
          state.records.splice(index, 1);
          return send(response, { id });
        }
      }
      return fail(response, 404, 'Unknown Cloudflare route');
    } catch (error) {
      if (error instanceof SyntaxError) {
        return fail(response, 400, 'Invalid JSON');
      }
      return fail(response, 500, 'Fake Cloudflare request failed');
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      }),
  );
  const { port } = server.address() as AddressInfo;
  return { state, baseUrl: `http://127.0.0.1:${port}/client/v4` };
}

/** Reads JSON from an SDK request in the test fixture. */
async function readBody<T>(request: IncomingMessage): Promise<T> {
  request.setEncoding('utf8');
  let text = '';
  for await (const chunk of request) {
    text += chunk;
  }
  return JSON.parse(text) as T;
}

/** Uses one item per page by default so the tests can exercise SDK pagination. */
function sendPage(response: ServerResponse, url: URL, items: unknown[]): void {
  const page = Number(url.searchParams.get('page') ?? 1);
  const perPage = Number(url.searchParams.get('per_page') ?? 1);
  const result = items.slice((page - 1) * perPage, page * perPage);
  send(response, result, {
    page,
    per_page: perPage,
    count: result.length,
    total_count: items.length,
    total_pages: Math.ceil(items.length / perPage),
  });
}

/** Sends a successful Cloudflare response. */
function send(response: ServerResponse, result: unknown, resultInfo?: object): void {
  response.writeHead(200, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      success: true,
      errors: [],
      messages: [],
      result,
      result_info: resultInfo,
    }),
  );
}

/** Sends a Cloudflare error without echoing request headers or body. */
function fail(response: ServerResponse, status: number, message: string, code: number = status): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      success: false,
      errors: [{ code, message }],
      messages: [],
      result: null,
    }),
  );
}
