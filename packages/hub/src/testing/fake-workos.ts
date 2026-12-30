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

interface FakeWorkOsState {
  online: boolean;
  refresh: 'offline' | { refreshToken: string } | { status: number; error: string } | null;
  user: FakeWorkOsUser;
  users: FakeWorkOsUser[];
  authTime: number;
  oauthResources: FakeResource[];
  redirectUris: FakeResource[];
  invitations: FakeInvitation[];
  invitationRefusals: Map<string, string>;
  beforeSendInvitation: (() => Promise<void>) | null;
  dropInvitationConnection: boolean;
  pageSize: number;
  failNext: { path: string; status: number } | null;
  requests: { path: string; body: Record<string, unknown> }[];
}

export interface FakeWorkOs {
  state: FakeWorkOsState;
  sign: (claims: JWTPayload, seconds: number) => Promise<string>;
  api: WorkOsApi & { https: false };
  settings: IntegrationSettings<'workos'>;
}

export const API_KEY = 'sk_test_0123456789abcdef';
const CLIENT_ID = 'client_hub';

/** Keeps the account behind each grant independent of the next browser sign-in. */
class RefreshAccounts {
  private readonly accounts = new Map<string, FakeWorkOsUser>();
  private sequence = 0;

  /** Generates distinct fixture tokens unless a test supplies a rotation response. */
  issue(person: FakeWorkOsUser, replacement?: string): string {
    let token = replacement;
    const existing = token === undefined ? undefined : this.accounts.get(token);
    if (token === undefined || (existing && existing.id !== person.id)) {
      do {
        this.sequence++;
        token = `refresh_${this.sequence}`;
      } while (this.accounts.has(token));
    }

    this.accounts.set(token, person);

    return token;
  }

  /** Resolves live account data even when the fixture replaced the original object. */
  current(token: string, state: FakeWorkOsState): FakeWorkOsUser | undefined {
    const account = this.accounts.get(token);
    if (!account) {
      return undefined;
    }

    if (state.user.id === account.id) {
      return state.user;
    }

    return state.users.find(({ id }) => id === account.id) ?? account;
  }
}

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
    authTime: Math.floor(Date.now() / 1000),
    oauthResources: [],
    redirectUris: [],
    invitations: [],
    invitationRefusals: new Map(),
    beforeSendInvitation: null,
    dropInvitationConnection: false,
    pageSize: 10,
    failNext: null,
    requests: [],
  };

  const accounts = new RefreshAccounts();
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

    if (pathname === '/oauth2/jwks') {
      return send(response, jwks);
    }

    if (pathname === '/user_management/authenticate') {
      const renewing = body.grant_type === 'refresh_token';
      const refresh = renewing ? state.refresh : null;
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

      const account = renewing ? accounts.current(body.refresh_token, state) : state.user;
      if (!account && !refresh) {
        return send(response, { error: 'invalid_grant' }, 400);
      }

      // SDK tests can supply an explicit refresh response without a preceding browser login.
      const person = account ?? state.user;
      const refreshToken = accounts.issue(person, refresh?.refreshToken);
      const accessToken = await sign({ sub: person.id, sid: 'session_1', auth_time: state.authTime }, 300);

      return send(response, {
        user: toUser(person),
        access_token: accessToken,
        refresh_token: refreshToken,
        authentication_method: 'GoogleOAuth',
      });
    }

    if (request.headers.authorization !== `Bearer ${API_KEY}`) {
      return send(response, { message: 'Unauthorized' }, 401);
    }

    if (pathname === '/user_management/users') {
      return send(response, { object: 'list', data: [], list_metadata: {} });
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

    const [, scope, collection, id, extra] = pathname.split('/');
    if (scope === 'user_management' && extra === undefined) {
      const path = `${request.method} ${pathname}`;
      if (state.failNext?.path === path) {
        const { status } = state.failNext;
        state.failNext = null;
        return send(response, { message: 'Forced failure' }, status);
      }

      if (collection === 'authkit_oauth_resources' && request.method === 'DELETE' && id) {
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
