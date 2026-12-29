import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { WorkOsApi } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import type { IntegrationSettings } from '@exposemcp/hub/settings/integrations.ts';
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';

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
  refresh: 'offline' | { refreshToken: string } | { status: number; error: string } | null;
  user: FakeWorkOsUser;
  users: FakeWorkOsUser[];
  accessTokenSeconds: number;
  authTime: number;
  apps: FakeWorkOsApp[];
  oauthResources: FakeResource[];
  redirectUris: FakeResource[];
  invitations: FakeInvitation[];
  authorizedApps: FakeAuthorizedApp[];
  beforeAuthorizedDelete: ((id: string) => Promise<number | undefined>) | null;
  invitationRefusals: Map<string, string>;
  beforeSendInvitation: (() => Promise<void>) | null;
  dropInvitationConnection: boolean;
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
    refresh: null,
    /** The user that the next login returns. */
    user: owner,
    users: [owner],
    accessTokenSeconds: 300,
    authTime: Math.floor(Date.now() / 1000),
    apps: [{ client_id: 'client_claude', name: 'Claude', redirect_uris: [{ uri: 'https://claude.ai/callback' }] }],
    oauthResources: [],
    redirectUris: [],
    invitations: [],
    authorizedApps: [],
    beforeAuthorizedDelete: null,
    invitationRefusals: new Map(),
    beforeSendInvitation: null,
    dropInvitationConnection: false,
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
      const refresh = body.grant_type === 'refresh_token' ? state.refresh : null;
      if (refresh && body.client_secret !== API_KEY) {
        return send(response, { error: 'invalid_client' }, 401);
      }
      if (refresh === 'offline') {
        request.socket.destroy();
        return;
      }
      if (refresh && 'status' in refresh) {
        return send(
          response,
          {
            error: refresh.error,
            error_description: `Rejected ${body.refresh_token} for ${state.user.email}`,
          },
          refresh.status,
        );
      }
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
        refresh_token: refresh?.refreshToken ?? 'refresh_1',
        authentication_method: 'GoogleOAuth',
      });
    }
    if (request.headers.authorization !== `Bearer ${API_KEY}`) {
      return send(response, { message: 'Unauthorized' }, 401);
    }
    const [, userScope, userCollection, authorizedUserId, authorizedCollection, authorizedId] = pathname.split('/');
    if (
      userScope === 'user_management' &&
      userCollection === 'users' &&
      authorizedUserId &&
      authorizedCollection === 'authorized_applications'
    ) {
      return serveAuthorizedApps(response, request.method, authorizedUserId, authorizedId, searchParams, state);
    }
    if (pathname === '/user_management/users') {
      return send(response, { object: 'list', data: [], list_metadata: {} });
    }
    const user = state.users.find(({ id }) => pathname === `/user_management/users/${id}`);
    if (user) {
      await state.beforeFindUser?.(user.id);
      return send(response, toUser(user));
    }
    if (pathname === '/user_management/invitations' || pathname.startsWith('/user_management/invitations/')) {
      if (state.dropInvitationConnection) {
        request.socket.destroy();
        return;
      }
      if (request.method === 'POST') {
        await state.beforeSendInvitation?.();
      }
      return serveInvitations(response, request.method, pathname, searchParams, body, state);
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
    const token = new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'key_1' })
      .setIssuer(claims.iss ?? origin)
      .setSubject(claims.sub ?? state.user.id)
      .setExpirationTime(Math.floor(Date.now() / 1000) + seconds);
    if (!Object.hasOwn(claims, 'iat')) {
      token.setIssuedAt();
    }
    return token.sign(privateKey);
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

interface FakeAuthorizedApp {
  userId: string;
  id: string;
  applicationId: string;
  clientId: string;
}

/** Serves account-scoped authorized application pages and deletion by application ID. */
async function serveAuthorizedApps(
  response: ServerResponse,
  method: string | undefined,
  userId: string,
  appId: string | undefined,
  query: URLSearchParams,
  state: FakeWorkOsState,
): Promise<void> {
  if (method === 'GET' && appId === undefined) {
    const matches = state.authorizedApps.filter((app) => app.userId === userId);
    const after = query.get('after');
    const start = after === null ? 0 : matches.findIndex(({ id }) => id === after) + 1;
    const page = matches.slice(start, start + state.pageSize);
    send(response, {
      object: 'list',
      data: page.map(toAuthorizedApp),
      list_metadata: { before: null, after: start + page.length < matches.length ? page.at(-1)?.id : null },
    });
    return;
  }
  if (method === 'DELETE' && appId !== undefined) {
    const status = await state.beforeAuthorizedDelete?.(appId);
    if (status !== undefined) {
      send(response, { message: 'Forced failure' }, status);
      return;
    }
    const failure = state.failNext;
    if (failure?.path === `DELETE /user_management/users/${userId}/authorized_applications/${appId}`) {
      state.failNext = null;
      send(response, { message: 'Forced failure' }, failure.status);
      return;
    }
    const index = state.authorizedApps.findIndex((app) => app.userId === userId && app.applicationId === appId);
    if (index >= 0) {
      state.authorizedApps.splice(index, 1);
      response.writeHead(204).end();
      return;
    }
  }
  send(response, { message: 'Not found' }, 404);
}

/** Serializes distinct authorization, application, and OAuth client IDs like WorkOS. */
function toAuthorizedApp({ id, applicationId, clientId }: FakeAuthorizedApp): object {
  return {
    object: 'authorized_connect_application',
    id,
    granted_scopes: ['openid'],
    application: {
      object: 'connect_application',
      id: applicationId,
      client_id: clientId,
      application_type: 'oauth',
      name: 'Fixture',
      description: null,
      scopes: [],
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      redirect_uris: [],
      uses_pkce: true,
      is_first_party: false,
      was_dynamically_registered: true,
      organization_id: null,
    },
  };
}

interface FakeInvitation {
  id: string;
  email: string;
  state: 'pending' | 'accepted' | 'expired' | 'revoked';
  organization_id: string | null;
}

/** Serves WorkOS-shaped invitation lists, creation, and resend responses. */
function serveInvitations(
  response: ServerResponse,
  method: string | undefined,
  path: string,
  query: URLSearchParams,
  body: Record<string, unknown>,
  state: FakeWorkOsState,
): void {
  const [, , , id, action] = path.split('/');
  if (method === 'GET' && !id) {
    const matches = state.invitations.filter(({ email }) => email === query.get('email'));
    const after = query.get('after');
    const start = after === null ? 0 : matches.findIndex((entry) => entry.id === after) + 1;
    if (after !== null && start === 0) {
      send(response, { message: 'Unknown cursor' }, 400);
      return;
    }
    const page = matches.slice(start, start + state.pageSize);
    send(response, {
      object: 'list',
      data: page.map(toInvitation),
      list_metadata: {
        before: null,
        after: start + page.length < matches.length ? page.at(-1)?.id : null,
      },
    });
    return;
  }
  if (method === 'POST' && !id && typeof body.email === 'string') {
    const reason = state.invitationRefusals.get(body.email);
    if (reason) {
      response.setHeader('x-request-id', 'request_invitation_refused');
      send(response, { code: 'user_already_exists', message: reason }, 422);
      return;
    }
    const invitation: FakeInvitation = {
      id: `invitation_${state.invitations.length + 1}`,
      email: body.email,
      state: 'pending',
      organization_id: null,
    };
    state.invitations.push(invitation);
    send(response, toInvitation(invitation), 201);
    return;
  }
  const invitation = state.invitations.find((entry) => entry.id === id);
  if (method === 'POST' && action === 'resend' && invitation?.state === 'pending') {
    send(response, toInvitation(invitation));
    return;
  }
  send(response, { message: 'Invitation not found' }, 404);
}

/** Supplies the wire fields returned by WorkOS, including fixture-only acceptance credentials. */
function toInvitation(invitation: FakeInvitation): object {
  return {
    ...invitation,
    object: 'invitation',
    accepted_at: null,
    accepted_user_id: null,
    revoked_at: null,
    inviter_user_id: null,
    role_slug: null,
    expires_at: '2027-01-01T00:00:00.000Z',
    created_at: '2026-12-26T00:00:00.000Z',
    updated_at: '2026-12-26T00:00:00.000Z',
    token: 'invitation_fixture_token',
    accept_invitation_url: 'https://example.com/invitation_fixture_token',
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
