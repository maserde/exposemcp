import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { IntegrationSettings } from '@exposemcp/hub/settings/integrations.ts';
import type { SetupInput } from '@exposemcp/hub/setup/set-up-hub.ts';
import { Provider } from 'oidc-provider';

type Metadata = Record<string, unknown>;

/** A local issuer using the library for authorization, consent, signing and grant validation. */
export class LocalIssuer {
  readonly settings: IntegrationSettings<'oidc'> = {
    issuerUrl: '',
    clientId: 'hub-test',
    clientSecret: 'test-only-client-secret',
    invitationUrl: null,
  };

  readonly metadata: Metadata = {};
  readonly omittedClaims = new Set<string>();
  readonly invitations: { authorization?: string; payload: unknown }[] = [];
  invitationStatus = 202;
  authenticationTime?: number;
  tokenError?: { status: number; code: string };
  disabled = false;
  unavailable = false;
  rotate = true;
  issueRefresh = true;
  verified: boolean | string = true;
  email: string | undefined = 'owner@example.com';
  subject = 'person-original';
  discoveryCount = 0;
  userInfoCount = 0;
  private readonly context: TestContext;

  /** Scopes the listener and signing fixture to a single test. */
  constructor(context: TestContext) {
    this.context = context;
  }

  /** Registers the random Hub port as the only permitted redirect. */
  async setup(publicUrl: string, name: 'keycloak' | 'oidc' = 'oidc'): Promise<SetupInput> {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    this.context.after(() => {
      server.closeAllConnections();
      server.close();
    });

    this.settings.issuerUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const provider = this.createProvider(publicUrl);
    this.customizeClaims(provider);

    const handle = provider.callback();
    server.on('request', async (request, response) => {
      if (this.unavailable) {
        response.writeHead(503).end('private-provider-description');
        return;
      }

      if (this.tokenError && request.url === '/token') {
        response.writeHead(this.tokenError.status, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({ error: this.tokenError.code, error_description: 'private-provider-description' }),
        );
        return;
      }

      if (request.url?.startsWith('/disabled-flow?')) {
        const target = new URL(request.url, this.settings.issuerUrl);
        const callback = new URL(`${publicUrl}/auth/callback`);
        callback.searchParams.set('state', target.searchParams.get('state') ?? '');
        callback.searchParams.set('error', 'unauthorized_client');
        callback.searchParams.set('iss', this.settings.issuerUrl);

        response.writeHead(302, { location: callback.href }).end();
        return;
      }

      if (request.url === '/invite') {
        let body = '';
        for await (const chunk of request) {
          body += chunk;
        }

        this.invitations.push({ authorization: request.headers.authorization, payload: JSON.parse(body) });

        response.writeHead(this.invitationStatus, { location: '/invite' }).end('private-invitation-answer');
        return;
      }

      await handle(request, response);
    });

    const { issuerUrl, clientId, clientSecret } = this.settings;
    const settings = name === 'oidc' ? this.settings : { issuerUrl, clientId, clientSecret };

    return { publicUrl, ownerEmail: 'owner@example.com', provider: name, settings };
  }

  /** Changes provider behavior at runtime without replacing the token endpoint. */
  private createProvider(publicUrl: string): Provider {
    const provider = new Provider(this.settings.issuerUrl, {
      clients: [
        {
          client_id: this.settings.clientId,
          client_secret: this.settings.clientSecret,
          redirect_uris: [`${publicUrl}/auth/callback`],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'client_secret_basic',
        },
      ],
      claims: { openid: ['sub', 'auth_time'], profile: ['name'], email: ['email', 'email_verified'] },
      scopes: ['openid', 'profile', 'email', 'offline_access'],
      conformIdTokenClaims: false,
      issueRefreshToken: () => this.issueRefresh,
      rotateRefreshToken: () => this.rotate,
      findAccount: async (_context, accountId) => {
        if (this.disabled) {
          return undefined;
        }

        return {
          accountId,
          claims: async () => ({
            sub: accountId,
            email: this.email,
            email_verified: this.verified,
            name: 'Test Owner',
          }),
        };
      },
    });

    provider.use(async (context, next) => {
      await next();

      if (context.path === '/.well-known/openid-configuration') {
        this.discoveryCount++;
        Object.assign(context.body as Metadata, this.metadata);
      }

      if (context.path === '/me') {
        this.userInfoCount++;
      }
    });

    return provider;
  }

  /** Changes selected claims before the library signs the ID token. */
  private customizeClaims(provider: Provider): void {
    const original = provider.IdToken.prototype.payload;
    const issuer = this;

    this.context.mock.method(
      provider.IdToken.prototype,
      'payload',
      async function (this: InstanceType<typeof provider.IdToken>) {
        const claims = await original.call(this);

        claims.sub = issuer.subject;
        if (issuer.authenticationTime !== undefined) {
          claims.auth_time = issuer.authenticationTime;
        }

        for (const claim of issuer.omittedClaims) {
          delete claims[claim];
        }

        return claims;
      },
    );
  }

  /** Submits the provider's development forms with an isolated cookie jar and stops at the Hub. */
  async authorize(target: string): Promise<URL> {
    const cookies = new Map<string, string>();
    let address = new URL(target);
    let prompt = 'login';

    for (let step = 0; step < 10; step++) {
      if (address.origin !== this.settings.issuerUrl) {
        assert.equal(address.pathname, '/auth/callback');
        assert.ok(address.searchParams.has('code'), address.searchParams.get('error') ?? 'Missing authorization code');
        return address;
      }

      const interaction = address.pathname.startsWith('/interaction/');
      const response = await fetch(address, {
        redirect: 'manual',
        headers: { cookie: [...cookies.values()].join('; ') },
        method: interaction ? 'POST' : 'GET',
        body: interaction ? new URLSearchParams({ prompt, login: 'person-original' }) : undefined,
      });

      if (interaction) {
        prompt = 'consent';
      }

      for (const header of response.headers.getSetCookie()) {
        const pair = header.split(';')[0]!;
        cookies.set(pair.split('=')[0]!, pair);
      }

      const redirect = response.headers.get('location');
      assert.ok(redirect, `Expected a redirect from ${address.pathname}, got ${response.status}`);
      address = new URL(redirect, address);
    }

    assert.fail('Too many provider redirects');
  }
}
