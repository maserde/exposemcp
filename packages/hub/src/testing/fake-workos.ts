import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';
import type { IntegrationSettings } from '../settings/integrations.ts';
import type { WorkOsApi } from '../workos/workos-connection.ts';

interface FakeWorkOsUser {
  id: string;
  email: string;
  email_verified: boolean;
  first_name?: string | null;
  last_name?: string | null;
  profile_picture_url?: string | null;
}

interface FakeWorkOsUserResponse extends FakeWorkOsUser {
  object: string;
  metadata: Record<never, never>;
}

interface FakeWorkOsApp {
  client_id: string;
  name: string;
  redirect_uris: { uri: string }[];
}

interface FakeWorkOsState {
  online: boolean;
  user: FakeWorkOsUser;
  users: FakeWorkOsUser[];
  accessTokenSeconds: number;
  authTime: number;
  apps: FakeWorkOsApp[];
  oauthResources: FakeResource[];
  redirectUris: FakeResource[];
  pageSize: number;
  failNext: { path: string; status: number } | null;
  beforeFindUser: ((id: string) => Promise<void>) | null;
  requests: { path: string; body: Record<string, unknown> }[];
}

export interface FakeWorkOs {
  state: FakeWorkOsState;
  sign: (claims: JWTPayload, seconds: number) => Promise<string>;
  api: WorkOsApi & { https: false };
  settings: IntegrationSettings<'workos'>;
  mcpToken: (hostname: string, claims?: JWTPayload, seconds?: number) => Promise<string>;
}

export const API_KEY = 'sk_test_0123456789abcdef';
const CLIENT_ID = 'client_hub';

/** A local stand-in for WorkOS with real signatures, so tests need no account and no internet. */
export async function startFakeWorkOs(t: TestContext): Promise<FakeWorkOs> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: 'key_1', alg: 'RS256', use: 'sig' }] };
  const owner = { id: 'user_owner', email: 'Owner@example.com', email_verified: true };
  const state: FakeWorkOsState = {
    online: true,
    /** The user that the next login returns. */
    user: owner,
    users: [owner],
    accessTokenSeconds: 300,
    authTime: Math.floor(Date.now() / 1000),
    apps: [{ client_id: 'client_claude', name: 'Claude', redirect_uris: [{ uri: 'https://claude.ai/callback' }] }],
    oauthResources: [],
    redirectUris: [],
    pageSize: 10,
    failNext: null,
    beforeFindUser: null,
    requests: [],
  };

  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url!, origin);
    let text = '';
    for await (const part of request) {
      text += part;
    }
    const body = text.startsWith('{') ? JSON.parse(text) : {};
    state.requests.push({ path: `${request.method} ${pathname}`, body });
    if (!state.online) {
      return void response.writeHead(500).end();
    }
    if (pathname === '/.well-known/oauth-authorization-server') {
      return send(response, { issuer: origin, jwks_uri: `${origin}/oauth2/jwks`, token_endpoint: `${origin}/token` });
    }
    if (pathname === '/oauth2/jwks' || pathname === `/sso/jwks/${CLIENT_ID}`) {
      return send(response, jwks);
    }
    if (pathname === '/user_management/authenticate') {
      if (body.code === 'verify-email') {
        response.setHeader('x-request-id', 'request_verify_email');
        return send(
          response,
          {
            code: 'email_verification_required',
            message: `Verify ${state.user.email} with pending_test_token before signing in`,
            pending_authentication_token: 'pending_test_token',
            user: toUser(state.user),
          },
          400,
        );
      }
      if (body.code === 'wrong') {
        return send(response, { error: 'invalid_grant', error_description: 'The code is not valid' }, 400);
      }
      return send(response, {
        user: toUser(state.user),
        access_token: await sign({ sid: 'session_1', auth_time: state.authTime }, state.accessTokenSeconds),
        refresh_token: 'refresh_1',
        authentication_method: 'GoogleOAuth',
      });
    }
    if (request.headers.authorization !== `Bearer ${API_KEY}`) {
      return send(response, { message: 'Unauthorized' }, 401);
    }
    if (pathname === '/user_management/users') {
      return send(response, { object: 'list', data: [], list_metadata: {} });
    }
    const user = state.users.find(({ id }) => pathname === `/user_management/users/${id}`);
    if (user) {
      await state.beforeFindUser?.(user.id);
      return send(response, toUser(user));
    }
    if (pathname === '/connect/applications') {
      return send(response, { data: state.apps, list_metadata: { after: null } });
    }
    const [, scope, collection, id, extra] = pathname.split('/');
    if (scope === 'user_management' && extra === undefined) {
      const path = `${request.method} ${pathname}`;
      if (state.failNext?.path === path) {
        const { status } = state.failNext;
        state.failNext = null;
        return send(response, { message: 'Forced failure' }, status);
      }
      if (collection === 'authkit_oauth_resources') {
        return serveResources(
          response,
          request.method,
          id,
          body,
          searchParams,
          state.pageSize,
          state.oauthResources,
          'authkit_oauth_resource',
        );
      }
      if (collection === 'redirect_uris') {
        return serveResources(
          response,
          request.method,
          id,
          body,
          searchParams,
          state.pageSize,
          state.redirectUris,
          'redirect_uri',
        );
      }
    }
    send(response, { message: 'Not found' }, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

  /** Signs a fixture token with a configurable lifetime and default issuer and subject. */
  function sign(claims: JWTPayload, seconds: number): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'key_1' })
      .setIssuer(claims.iss ?? origin)
      .setSubject(claims.sub ?? state.user.id)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + seconds)
      .sign(privateKey);
  }

  return {
    state,
    sign,
    api: { apiHostname: '127.0.0.1', port, https: false } satisfies WorkOsApi,
    settings: { clientId: CLIENT_ID, authkitUrl: origin, apiKey: API_KEY } satisfies IntegrationSettings<'workos'>,
    /** Returns a fixture token for the given MCP hostname, with optional claim and lifetime overrides. */
    mcpToken: (hostname: string, claims: JWTPayload = {}, seconds: number = 300): Promise<string> =>
      sign({ aud: `https://${hostname}/mcp`, sub: 'user_owner', client_id: 'client_claude', ...claims }, seconds),
  };
}

interface FakeResource {
  id: string;
  uri: string;
  object: string;
  default: boolean;
  created_at: string;
  updated_at: string;
}

/** Serves the resource API shape shared by both WorkOS collections. */
function serveResources(
  response: ServerResponse,
  method: string | undefined,
  id: string | undefined,
  body: Record<string, unknown>,
  query: URLSearchParams,
  pageSize: number,
  resources: FakeResource[],
  object: 'authkit_oauth_resource' | 'redirect_uri',
): void {
  if (method === 'GET' && id === undefined) {
    const after = query.get('after');
    const start = after === null ? 0 : resources.findIndex((entry) => entry.id === after) + 1;
    if (after !== null && start === 0) {
      send(response, { message: 'Unknown cursor' }, 400);
      return;
    }
    const data = resources.slice(start, start + pageSize);
    send(response, {
      object: 'list',
      data,
      list_metadata: {
        before: data[0]?.id ?? null,
        after: start + data.length < resources.length ? data.at(-1)?.id : null,
      },
    });
    return;
  }
  if (method === 'POST' && id === undefined) {
    const { uri } = body;
    if (typeof uri !== 'string' || resources.some((entry) => entry.uri === uri)) {
      send(response, { message: 'Invalid or duplicate URI' }, 422);
      return;
    }
    const timestamp = new Date().toISOString();
    const entry = {
      object,
      id: `${object}_${crypto.randomUUID()}`,
      uri,
      default: false,
      created_at: timestamp,
      updated_at: timestamp,
    };
    resources.push(entry);
    send(response, entry, 201);
    return;
  }
  if (method === 'DELETE' && id !== undefined) {
    const index = resources.findIndex((entry) => entry.id === id);
    if (index !== -1) {
      resources.splice(index, 1);
      response.writeHead(204).end();
      return;
    }
  }
  send(response, { message: 'Not found' }, 404);
}

/** Adds the WorkOS response fields expected by the SDK when it reads the fixture user. */
function toUser(user: FakeWorkOsUser): FakeWorkOsUserResponse {
  return { object: 'user', first_name: null, last_name: null, metadata: {}, ...user };
}

/** Ends the fixture response with JSON and the supplied status, defaulting to success. */
function send(response: ServerResponse, body: object, status: number = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}
