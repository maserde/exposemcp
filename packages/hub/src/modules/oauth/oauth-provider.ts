import { randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import {
  type Account,
  type AccountClaims,
  type Adapter,
  type Client,
  type Configuration,
  type FindAccount,
  interactionPolicy,
  type KoaContextWithOIDC,
  Provider,
  type ResourceServer,
} from 'oidc-provider';
import { z } from 'zod';
import {
  ACCESS_TOKEN_LIFETIME_SECONDS,
  AUTHORIZATION_CODE_LIFETIME_SECONDS,
  GRANT_LIFETIME_SECONDS,
  LOGIN_ATTEMPT_LIFETIME_SECONDS,
  LOGIN_PATH,
  MCP_SCOPE,
  OAUTH_SCOPES,
  oauthLogEvents,
  oauthRoutes,
  REFRESH_TOKEN_LIFETIME_SECONDS,
  SIGNING_ALGORITHM,
} from './oauth-constants.ts';
import { oauthErrors, SERVER_ERROR } from './oauth-errors.ts';
import { errorPage } from './oauth-pages.ts';
import { digest } from './oauth-repository.ts';
import type { OAuthKeys, OAuthService } from './oauth-service.ts';

type ProviderFeatures = NonNullable<Configuration['features']>;

/** Checks the canonical hostname, including all addresses in the IPv4 loopback network. */
function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || (isIPv4(hostname) && hostname.startsWith('127.'));
}

/** Leaves malformed URIs to the library but never permits remote cleartext callbacks. */
function validateRedirects(redirects: readonly string[]): void {
  for (const redirect of redirects) {
    const url = URL.parse(redirect);
    if (url?.protocol === 'http:' && !isLoopback(url.hostname)) {
      throw oauthErrors.remoteHttpRedirect();
    }
  }
}

/** Selects native defaults only for app links and loopbacks supported by the library's native validator. */
function isInstalledAppAddress(uri: string): boolean {
  const url = URL.parse(uri);
  if (!url) {
    return false;
  }

  // oidc-provider only accepts these three native loopbacks. Other 127/8 addresses use exact web URI matching.
  return !['http:', 'https:'].includes(url.protocol) || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

/** Applies redirect policy to the library's parsed registration before client creation. */
function registrationId(context: KoaContextWithOIDC): string {
  const body = context.oidc.body;
  const redirects = z.array(z.string()).safeParse(body?.redirect_uris);
  if (body && redirects.success) {
    validateRedirects(redirects.data);
    if (body.application_type === undefined && redirects.data.some(isInstalledAppAddress)) {
      body.application_type = 'native';
    }
  }

  return randomUUID();
}

/** Applies the same redirect policy to cached and newly fetched metadata. */
function allowMetadataClient(_context: KoaContextWithOIDC, client: Client): boolean {
  validateRedirects(client.redirectUris ?? []);

  return true;
}

/** Configures both supported client sources without issuing management credentials. */
function clientRules(): ProviderFeatures {
  return {
    registration: { enabled: true, idFactory: registrationId, issueRegistrationAccessToken: false },
    clientIdMetadataDocument: { enabled: true, ack: 'draft-03', allowClient: allowMetadataClient },
    registrationManagement: { enabled: false },
  };
}

/** Requires fresh login and consent results for every interaction. */
function loginAndConsentPolicy(): ReturnType<typeof interactionPolicy.base> {
  const { Check, base } = interactionPolicy;
  const prompts = base();

  for (const name of ['login', 'consent'] as const) {
    const check = new Check(`always_${name}`, `Each client requires ${name}`, (context) =>
      context.oidc.result?.[name] ? Check.NO_NEED_TO_PROMPT : Check.REQUEST_PROMPT,
    );
    prompts.get(name)!.checks.add(check);
  }

  return prompts;
}

/** Restricts access tokens to one currently exposed resource. */
function resourceRules(service: OAuthService): ProviderFeatures['resourceIndicators'] {
  return {
    enabled: true,
    /** Allows omission only when the grant already names one resource. */
    defaultResource: (_context, _client, granted): string | undefined => {
      if (granted?.length !== 1) {
        throw oauthErrors.unknownResource();
      }

      return granted[0];
    },
    /** Reuses the original audience on renewal. */
    useGrantedResource: (): boolean => true,
    /** Rechecks exposure before signing the JWT. */
    getResourceServerInfo: async (context, address, client): Promise<ResourceServer> => {
      if (Array.isArray(context.oidc.params?.resource)) {
        throw oauthErrors.unknownResource();
      }

      const requestContext = service.requestContext(context.req);
      requestContext.clientId = client.clientId;
      requestContext.mcp = await service.exposedMcpName(address);

      return {
        scope: MCP_SCOPE,
        audience: address,
        accessTokenTTL: ACCESS_TOKEN_LIFETIME_SECONDS,
        accessTokenFormat: 'jwt',
        jwt: { sign: { alg: SIGNING_ALGORITHM } },
      };
    },
  };
}

/** Adds the mandatory scope exactly once while preserving client-requested scopes. */
function withMcpScope(scope: string = ''): string {
  return [...new Set([...scope.split(' ').filter(Boolean), MCP_SCOPE])].join(' ');
}

/** Checks the original provider login before the library consumes a refresh token. */
function accountLookup(service: OAuthService): FindAccount {
  return async (context, subject, token): Promise<Account | undefined> => {
    if (token?.kind === 'RefreshToken') {
      if (!token.grantId) {
        return undefined;
      }

      const requestContext = service.requestContext(context.req);
      requestContext.clientId = token.clientId;
      if (token.consumed) {
        await service.options.records.revoke(token.grantId);
        service.log('warn', oauthLogEvents.renewalRefused, requestContext);
        return undefined;
      }

      const address = Array.isArray(token.resource) ? token.resource[0] : token.resource;
      requestContext.mcp = await service.exposedMcpName(address);
      const params = context.oidc.params;
      if (params?.scope && typeof params.scope === 'string') {
        params.scope = withMcpScope(params.scope);
      }

      if (!(await service.renew(token.grantId, subject, requestContext))) {
        return undefined;
      }
    }

    return {
      accountId: subject,
      /** Releases no profile information to the client. */
      claims: async (): Promise<AccountClaims> => ({ sub: subject }),
    };
  };
}

/** Fails closed when the provider cannot install its protected dispatcher. */
async function protectedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  if (!init || !('dispatcher' in init) || !init.dispatcher) {
    throw oauthErrors.missingFetchProtection();
  }

  return fetch(input, init);
}

/** Enables only the OAuth features exposed by the Hub. */
function providerFeatures(service: OAuthService): ProviderFeatures {
  return {
    ...clientRules(),
    resourceIndicators: resourceRules(service),
    revocation: {
      enabled: true,
      /** Restricts revocation to the originating client. */
      allowedPolicy: (_context, client, token): boolean => client.clientId === token.clientId,
    },
    devInteractions: { enabled: false },
    deviceFlow: { enabled: false },
    userinfo: { enabled: false },
    introspection: { enabled: false },
    clientCredentials: { enabled: false },
    rpInitiatedLogout: { enabled: false },
    pushedAuthorizationRequests: { enabled: false },
    dPoP: { enabled: false },
  };
}

/** Keeps code and refresh grants independent of library browser sessions. */
function tokenRules(): Configuration {
  return {
    scopes: [...OAUTH_SCOPES],
    /** A late renewal cannot use another login after its original grant was removed. */
    extraTokenClaims: (_context, token): Record<string, string> | undefined => {
      if ('grantId' in token && token.grantId) {
        return { grant_hash: digest(token.grantId) };
      }

      return undefined;
    },
    claims: { openid: ['sub'], profile: [], email: [] },
    responseTypes: ['code'],
    pkce: {
      /** Requires PKCE even for confidential clients. */
      required: (): boolean => true,
    },
    clientDefaults: { token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] },
    ttl: {
      Session: LOGIN_ATTEMPT_LIFETIME_SECONDS,
      IdToken: ACCESS_TOKEN_LIFETIME_SECONDS,
      AccessToken: ACCESS_TOKEN_LIFETIME_SECONDS,
      AuthorizationCode: AUTHORIZATION_CODE_LIFETIME_SECONDS,
      Interaction: LOGIN_ATTEMPT_LIFETIME_SECONDS,
      RefreshToken: REFRESH_TOKEN_LIFETIME_SECONDS,
      Grant: GRANT_LIFETIME_SECONDS,
    },
    rotateRefreshToken: true,
    /** Honors an explicit code-only grant list. */
    issueRefreshToken: (_context, client): boolean => client.grantTypeAllowed('refresh_token'),
    /** Keeps grants usable without restoring an earlier browser session. */
    expiresWithSession: (): boolean => false,
  };
}

/** Creates the issuer using library-provided protocol validation, interaction and token handling. */
export function createProvider(service: OAuthService, issuer: string, keys: OAuthKeys): Provider {
  const provider = new Provider(issuer, {
    ...tokenRules(),
    /** Creates the persistent adapter for each model. */
    adapter: (name: string): Adapter => service.options.records.adapter(name),
    jwks: { keys: [keys.jwk] },
    cookies: {
      keys: [keys.cookie],
      short: { secure: true, sameSite: 'lax', httpOnly: true },
      long: { secure: true, sameSite: 'lax', httpOnly: true },
    },
    routes: oauthRoutes,
    features: providerFeatures(service),
    fetch: protectedFetch,
    interactions: {
      policy: loginAndConsentPolicy(),
      /** Starts the browser flow for this interaction. */
      url: (_context, interaction): string => `${LOGIN_PATH}/${interaction.uid}`,
    },
    findAccount: accountLookup(service),
    /** Shows only the public OAuth error identifier. */
    renderError: (context, response): void => {
      const failure = errorPage(typeof response.error === 'string' ? response.error : SERVER_ERROR);
      context.set(failure.headers);
      context.body = failure.html;
    },
  });

  provider.proxy = true;
  provider.use(async (context, next) => {
    const scope = context.query.scope;
    if (context.path === oauthRoutes.authorization && context.method === 'GET' && !Array.isArray(scope)) {
      context.query = { ...context.query, scope: withMcpScope(scope) };
    }

    await next();
  });

  provider.on('registration_create.success', (context, client) =>
    service.log('info', oauthLogEvents.registered, {
      ...service.requestContext(context.req),
      clientId: client.clientId,
    }),
  );

  provider.on('server_error', (context, error) =>
    service.log('error', oauthLogEvents.unexpectedError, service.requestContext(context.req), error),
  );

  return provider;
}
