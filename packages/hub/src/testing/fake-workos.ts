import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';
import type { IntegrationSettings } from '../settings/integrations.ts';
import type { WorkOsApi } from '../workos/workos-connection.ts';

export const API_KEY = 'sk_test_0123456789abcdef';
const CLIENT_ID = 'client_hub';

/** A local stand-in for WorkOS with real signatures, so tests need no account and no internet. */
export async function startFakeWorkOs(t: TestContext) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: 'key_1', alg: 'RS256', use: 'sig' }] };
  const owner = { id: 'user_owner', email: 'Owner@example.com', email_verified: true };
  const state = {
    online: true,
    /** The user that the next login returns. */
    user: owner,
    users: [owner],
    accessTokenSeconds: 300,
    authTime: Math.floor(Date.now() / 1000),
    apps: [{ client_id: 'client_claude', name: 'Claude', redirect_uris: [{ uri: 'https://claude.ai/callback' }] }],
    requests: [] as { path: string; body: Record<string, unknown> }[],
  };

  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url!, origin);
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
      return send(response, toUser(user));
    }
    if (pathname === '/connect/applications') {
      return send(response, { data: state.apps, list_metadata: { after: null } });
    }
    send(response, { message: 'Not found' }, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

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
    /** A token for one MCP, as an MCP client gets it from AuthKit. */
    mcpToken: (hostname: string, claims: JWTPayload = {}, seconds = 300) =>
      sign({ aud: `https://${hostname}/mcp`, sub: 'user_owner', client_id: 'client_claude', ...claims }, seconds),
  };
}

function toUser(user: { id: string; email: string; email_verified: boolean }) {
  return { object: 'user', first_name: null, last_name: null, metadata: {}, ...user };
}

function send(response: ServerResponse, body: object, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}
