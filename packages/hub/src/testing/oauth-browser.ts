import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { online, startTestHub } from './start-test-hub.ts';

interface BrowserCookie {
  pair: string;
  path: string;
}

export type OAuthTestHub = Awaited<ReturnType<typeof startTestHub>>;

export type OAuthResponseBody = ReturnType<typeof JSON.parse>;

export const clientRedirectUri = 'https://app.example.com/callback';

export const mcpResourceAddress = 'https://mcp-files.example.com/mcp';

/** Checks persisted login rows after HTTP operations, including cancellations that never issue a token. */
export async function hasStoredLogin(hub: OAuthTestHub, userId: string, clientId: string): Promise<boolean> {
  const db = openDatabase(hub.paths.database);
  try {
    const row = await db
      .selectFrom('oauth_logins')
      .select('grant_id')
      .where('user_id', '=', userId)
      .where('client_id', '=', clientId)
      .limit(1)
      .executeTakeFirst();

    return row !== undefined;
  } finally {
    await db.destroy();
  }
}

/** Starts a Hub with the files MCP exposed for authorization. */
export async function startOAuthTestHub(t: TestContext): Promise<OAuthTestHub> {
  const testHub = await startTestHub(t);
  await testHub.logIn();
  await testHub.connectRelay('office', [online('files', ['read'])]);
  await testHub.expose('files');

  return testHub;
}

/** Models one browser tab sharing path-scoped cookies with other tabs. */
export class Browser {
  readonly jar: Map<string, BrowserCookie>;
  readonly hub: OAuthTestHub;
  client = '';
  verifier = '';
  uri = clientRedirectUri;
  resource = mcpResourceAddress;

  /** Creates a fresh browser or joins another tab's cookie jar. */
  constructor(hub: OAuthTestHub, jar: Map<string, BrowserCookie> = new Map()) {
    this.hub = hub;
    this.jar = jar;
  }

  /** Maps the tunnel's HTTPS URLs to the HTTP test listener. */
  async visit(path: string, options: RequestInit = {}, cookies: boolean = true): Promise<Response> {
    const url = new URL(path, this.hub.url);
    assert.equal(url.host, new URL(this.hub.url).host);

    const cookie = [...this.jar.values()]
      .filter(({ path }) => url.pathname === path || url.pathname.startsWith(path.endsWith('/') ? path : `${path}/`))
      .sort((left, right) => right.path.length - left.path.length)
      .map(({ pair }) => pair)
      .join('; ');

    const response = await fetch(this.hub.url + url.pathname + url.search, {
      ...options,
      redirect: 'manual',
      headers: { ...(cookies ? { cookie } : {}), ...options.headers },
    });

    for (const line of response.headers.getSetCookie()) {
      this.storeCookie(line, url.pathname);
    }

    return response;
  }

  /** Replaces or expires only the cookie with the same name and path. */
  private storeCookie(line: string, pathname: string): void {
    const pair = line.split(';')[0]!;
    const name = pair.slice(0, pair.indexOf('='));
    const defaultPath = pathname.slice(0, pathname.lastIndexOf('/')) || '/';
    const path = /;\s*Path=([^;]+)/i.exec(line)?.[1] ?? defaultPath;
    const cookieKey = `${path}:${name}`;
    const expires = /;\s*Expires=([^;]+)/i.exec(line)?.[1];

    if (/;\s*Max-Age=0(?:;|$)/i.test(line) || (expires && Date.parse(expires) <= Date.now())) {
      this.jar.delete(cookieKey);
      return;
    }

    this.jar.set(cookieKey, { pair, path });
  }

  /** Registers a public client, omitting grant_types when explicitly passed null. */
  async register(
    uri: string = clientRedirectUri,
    name: string = 'Example',
    ip: string = '192.0.2.1',
    grantTypes: string[] | null = ['authorization_code', 'refresh_token'],
  ): Promise<OAuthResponseBody> {
    const response = await this.visit('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
      body: JSON.stringify({
        client_name: name,
        redirect_uris: [uri],
        grant_types: grantTypes ?? undefined,
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    });

    const result = (await response.json()) as OAuthResponseBody;
    if (response.status === 201) {
      this.client = result.client_id;
      this.uri = uri;
    }

    return { ...result, status: response.status };
  }

  /** Builds an S256 authorization request with optional scopes and resource. */
  async authorize(
    resource: string | null = mcpResourceAddress,
    scope: string = 'openid profile email offline_access',
    pkce: boolean = true,
  ): Promise<Response> {
    this.verifier = randomBytes(32).toString('base64url');
    const query = new URLSearchParams({
      client_id: this.client,
      redirect_uri: this.uri,
      response_type: 'code',
      state: 'client-state',
      ...(resource !== null && { resource }),
      ...(scope && { scope }),
      ...(pkce && {
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(this.verifier).digest('base64url'),
      }),
    });

    return this.visit(`/oauth/authorize?${query}`);
  }

  /** Pauses at the provider before the callback. */
  async startLogin(scope?: string): Promise<string> {
    const authorization = await this.authorize(this.resource, scope);
    const path = locationOf(authorization);
    assert.match(path, /\/oauth\/login\//);

    const start = await this.visit(path);
    const target = new URL(locationOf(start));
    assert.equal(target.searchParams.get('redirect_uri'), `${this.hub.url}/auth/callback`);
    assert.equal(target.searchParams.has('max_age'), false);

    const state = target.searchParams.get('state');
    assert.ok(state);

    return state;
  }

  /** Sends the external provider response from this browser. */
  async finishLogin(state: string): Promise<string> {
    const callback = await this.visit(`/auth/callback?${new URLSearchParams({ state, code: 'good' })}`);
    const consent = locationOf(callback);
    assert.match(consent, /\/consent$/);

    return consent;
  }

  /** Completes the provider round trip for this tab. */
  async login(scope?: string): Promise<string> {
    return this.finishLogin(await this.startLogin(scope));
  }

  /** Submits a decision without following the redirect. */
  decide(
    path: string,
    decision: string = 'allow',
    origin: string = this.hub.url,
    cookies: boolean = true,
  ): Promise<Response> {
    return this.visit(path, { method: 'POST', headers: { origin }, body: new URLSearchParams({ decision }) }, cookies);
  }

  /** Resumes the library interaction and captures the client's query string. */
  async complete(path: string, decision: string = 'allow'): Promise<URLSearchParams> {
    const response = await this.decide(path, decision);
    const resume = await this.visit(locationOf(response));
    const url = new URL(locationOf(resume));

    assert.equal(url.href.split('?')[0], this.uri);
    assert.equal(url.searchParams.get('state'), 'client-state');

    return url.searchParams;
  }

  /** Posts a token request to the real endpoint. */
  async token(params: Record<string, string>): Promise<OAuthResponseBody> {
    const response = await this.visit('/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({ client_id: this.client, ...params }),
    });

    return { ...((await response.json()) as OAuthResponseBody), status: response.status };
  }

  /** Exchanges a code with the original or an intentionally wrong verifier. */
  async exchange(path: string, verifier: string = this.verifier): Promise<OAuthResponseBody> {
    const params = await this.complete(path);
    assert.equal(params.get('error'), null);

    return this.token({
      grant_type: 'authorization_code',
      code: params.get('code')!,
      redirect_uri: this.uri,
      code_verifier: verifier,
      resource: this.resource,
    });
  }

  /** Requests rotating credentials without repeating the resource. */
  refresh(token: string): Promise<OAuthResponseBody> {
    return this.token({ grant_type: 'refresh_token', refresh_token: token });
  }
}

/** Issues a pre-BE-103 grant without changing the request-time membership checks. */
export async function legacyGrant<Result>(
  t: TestContext,
  hub: OAuthTestHub,
  issue: () => Promise<Result>,
): Promise<Result> {
  const membership = t.mock.method(
    hub.hub.oauth.options.admission,
    'entryCreatedAt',
    async () => '2020-01-01T00:00:00.000Z',
  );

  try {
    return await issue();
  } finally {
    membership.mock.restore();
  }
}

/** Seeds an old client for management tests without issuing a grant to an unlisted person. */
export async function seedLegacyClient(
  hub: OAuthTestHub,
  userId: string,
  email: string,
  name: string,
  mcpId: string,
): Promise<void> {
  const database = openDatabase(hub.paths.database);
  const timestamp = new Date().toISOString();

  try {
    await database
      .insertInto('credentials')
      .values({
        id: 'crd_fixture',
        name,
        type: 'oauth_grant',
        status: 'revoked',
        user_id: userId,
        user_email: email,
        client_id: 'client_claude',
        requested_mcp_id: mcpId,
        redirect_uris: JSON.stringify(['https://claude.ai/callback']),
        created_at: timestamp,
        updated_at: timestamp,
      })
      .execute();
  } finally {
    await database.destroy();
  }
}

export interface TestClient {
  name: string;
  redirectUris: string[];
}

/** Keeps stable registration IDs for seeded grants while using the real authorization, consent and token endpoints. */
export class HubTokens {
  readonly clients = new Map<string, TestClient>([
    ['client_claude', { name: 'Claude', redirectUris: ['https://claude.ai/callback'] }],
  ]);
  private readonly hub: OAuthTestHub;
  private pending: Promise<void> = Promise.resolve();

  /** Shares the fixture's browser listener and login provider. */
  constructor(hub: OAuthTestHub) {
    this.hub = hub;
  }

  /** Serializes browser logins because the fake provider has one current person. */
  issue(hostname: string, claims: Record<string, unknown> = {}): Promise<string> {
    const result = this.pending.then(() => this.authorize(hostname, claims));
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  }

  /** Reuses an existing registration and restores the browser identity after each login. */
  private async authorize(hostname: string, claims: Record<string, unknown>): Promise<string> {
    const browser = new Browser(this.hub);
    browser.resource = `https://${hostname}/mcp`;
    browser.client = String(claims.client_id ?? 'client_claude');
    const client = this.clients.get(browser.client) ?? {
      name: browser.client,
      redirectUris: [`https://app.example.com/${encodeURIComponent(browser.client)}/callback`],
    };

    browser.uri = client.redirectUris[0]!;

    const registrations = this.hub.hub.oauth.options.records.adapter('Client');
    if (!(await registrations.find(browser.client))) {
      await registrations.upsert(
        browser.client,
        {
          client_id: browser.client,
          client_name: client.name,
          redirect_uris: client.redirectUris,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        },
        3600,
      );
    }

    const { state } = this.hub.workos;
    const previous = state.user;
    const subject = String(claims.sub ?? 'user_owner');
    const person = state.users.find(({ id }) => id === subject) ?? (previous.id === subject ? previous : undefined);
    assert.ok(person, `Missing login fixture for ${subject}`);

    state.user = person;
    try {
      const result = await browser.exchange(await browser.login());

      assert.equal(result.status, 200);

      return result.access_token;
    } finally {
      state.user = previous;
    }
  }
}

/** Checks for a redirect without including secret query parameters in diagnostics. */
export function locationOf(response: Response): string {
  assert.ok([302, 303].includes(response.status), `Expected redirect, got ${response.status}`);
  const location = response.headers.get('location');
  assert.ok(location);

  return location;
}
