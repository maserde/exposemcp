import { type IntegrationSettings, type ProviderName, providerAddress } from '@exposemcp/hub/settings/integrations.ts';
import { SECOND_MS } from '@exposemcp/shared';
import * as client from 'openid-client';
import { z } from 'zod';
import {
  DISCOVERY_LIFETIME_MS,
  INVALID_GRANT,
  LOGIN_REQUIRED,
  LOGIN_SCOPE,
  PKCE_METHOD,
  REQUEST_TIMEOUT_SECONDS,
  SIGNING_ALGORITHMS,
} from './oidc-constants.ts';
import { oidcErrors, safeOidcError } from './oidc-errors.ts';

export type OidcSettings = IntegrationSettings<'keycloak' | 'oidc'>;

const capabilities = z.array(z.string());

/** Matches only explicit invalid grants, not a gateway or client authentication failure. */
export function invalidGrant(error: unknown): boolean {
  return error instanceof client.ResponseBodyError && error.status === 400 && error.error === INVALID_GRANT;
}

/** Rejects unsafe discovered destinations even when development permits a loopback issuer. */
function validEndpoint(value: unknown, localIssuer: boolean): boolean {
  const parsed = providerAddress.safeParse(value);

  return parsed.success && (localIssuer || parsed.data.startsWith('https://'));
}

/** Collects independent metadata errors before making a credential-bearing request. */
function missingCapabilities(metadata: client.ServerMetadata, issuer: string): string[] {
  const missing: string[] = [];
  const localIssuer = issuer.startsWith('http:');
  if (metadata.issuer !== issuer) {
    missing.push('exact issuer');
  }

  const grants = capabilities.safeParse(metadata.grant_types_supported).data ?? [];
  const responses = capabilities.safeParse(metadata.response_types_supported).data ?? [];
  const hasEndpoints =
    validEndpoint(metadata.authorization_endpoint, localIssuer) && validEndpoint(metadata.token_endpoint, localIssuer);
  if (!hasEndpoints || !responses.includes('code') || !grants.includes('authorization_code')) {
    missing.push('authorization code flow');
  }

  if (!capabilities.safeParse(metadata.code_challenge_methods_supported).data?.includes(PKCE_METHOD)) {
    missing.push('PKCE S256');
  }

  if (!grants.includes('refresh_token')) {
    missing.push('refresh tokens');
  }

  const algorithms = capabilities.safeParse(metadata.id_token_signing_alg_values_supported).data;
  if (
    !validEndpoint(metadata.jwks_uri, localIssuer) ||
    !SIGNING_ALGORITHMS.some((algorithm) => algorithms?.includes(algorithm))
  ) {
    missing.push('signed ID tokens');
  }

  // Discovery can omit supported claims, so only the actual login establishes claim availability.
  for (const field of ['userinfo_endpoint', 'end_session_endpoint'] as const) {
    if (metadata[field] !== undefined && !validEndpoint(metadata[field], localIssuer)) {
      missing.push(field);
    }
  }

  return missing;
}

/** Uses the explicit discovery document so even a trailing slash is compared as supplied. */
export async function discover(settings: OidcSettings): Promise<client.Configuration> {
  const { issuerUrl, clientId, clientSecret } = settings;
  const documentUrl = new URL(`${issuerUrl.replace(/\/$/, '')}/.well-known/openid-configuration`);
  const extensions = documentUrl.protocol === 'http:' ? [client.allowInsecureRequests] : [];

  const discovered = await client
    .discovery(documentUrl, clientId, undefined, undefined, {
      timeout: REQUEST_TIMEOUT_SECONDS,
      execute: extensions,
    })
    .catch((cause: unknown) => {
      throw oidcErrors.discoveryFailed(cause);
    });

  const metadata = discovered.serverMetadata();
  const missing = missingCapabilities(metadata, issuerUrl);
  if (missing.length) {
    throw oidcErrors.settingsIncomplete(missing);
  }

  const signingAlgorithm = SIGNING_ALGORITHMS.find((algorithm) =>
    metadata.id_token_signing_alg_values_supported?.includes(algorithm),
  );
  const methods = metadata.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
  const authentication = methods.includes('client_secret_basic')
    ? client.ClientSecretBasic(clientSecret)
    : client.ClientSecretPost(clientSecret);

  const configuration = new client.Configuration(
    metadata,
    clientId,
    { id_token_signed_response_alg: signingAlgorithm },
    authentication,
  );
  configuration.timeout = REQUEST_TIMEOUT_SECONDS;
  for (const extension of extensions) {
    extension(configuration);
  }

  client.enableNonRepudiationChecks(configuration);

  return configuration;
}

/** Checks Standard Flow without sending cookies or following a redirect to the Hub. */
async function testStandardFlow(configuration: client.Configuration, redirectUri: string): Promise<void> {
  const state = client.randomState();
  const target = client.buildAuthorizationUrl(configuration, {
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: LOGIN_SCOPE,
    prompt: 'none',
    state,
    code_challenge: await client.calculatePKCECodeChallenge(client.randomPKCECodeVerifier()),
    code_challenge_method: PKCE_METHOD,
  });

  const response = await fetch(target, {
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_SECONDS * SECOND_MS),
  }).catch((cause: unknown) => {
    throw oidcErrors.authorizationProbeFailed(cause);
  });

  await response.body?.cancel();
  if (response.status >= 500 || response.status === 429) {
    throw oidcErrors.authorizationProbeFailed(response);
  }

  const location = response.headers.get('location');
  const callback = location && URL.parse(location, target);
  const isRedirect = response.status === 302 || response.status === 303;
  if (!isRedirect || !callback || callback.hash || callback.href.split('?')[0] !== redirectUri) {
    throw oidcErrors.settingsIncomplete(['Standard Flow or the registered redirect URI']);
  }

  const parameters = callback.searchParams;
  if (parameters.get('state') !== state || parameters.get('error') !== LOGIN_REQUIRED) {
    throw oidcErrors.settingsIncomplete(['Standard Flow (authorization code flow)']);
  }
}

/** Tests client authentication without requiring a browser login. */
export async function testClient(
  settings: OidcSettings,
  redirectUri: string,
  provider: ProviderName = 'oidc',
): Promise<void> {
  const configuration = await discover(settings);

  // An invented code must fail after client authentication, not at the client credentials check.
  try {
    await client.genericGrantRequest(configuration, 'authorization_code', {
      code: client.randomState(),
      code_verifier: client.randomPKCECodeVerifier(),
      redirect_uri: redirectUri,
    });
  } catch (error) {
    if (invalidGrant(error)) {
      // Keycloak rejects invented codes even when the client's Standard Flow is disabled.
      if (provider === 'keycloak') {
        await testStandardFlow(configuration, redirectUri);
      }

      return;
    }

    const { code, causeCode, status, name } = safeOidcError(error);
    if (status === 401 || code === 'invalid_client' || code === 'unauthorized_client') {
      throw oidcErrors.settingsIncomplete(['client ID or client secret']);
    }

    const reason = causeCode ?? code ?? name;
    throw oidcErrors.unexpectedTokenResponse(status ? `HTTP ${status}, ${reason}` : reason);
  }

  throw oidcErrors.unexpectedTokenResponse('expected invalid_grant');
}

interface CachedClient {
  settings: OidcSettings;
  expiresAt: number;
  configuration: client.Configuration;
}

/** A Hub has one active issuer and client; replace the single entry on any settings change. */
export class DiscoveryCache {
  private current?: CachedClient;

  /** Reuses a configuration only while credentials and signing metadata remain current. */
  async get(settings: OidcSettings): Promise<client.Configuration> {
    const cached = this.current;
    if (cached && cached.expiresAt > Date.now() && JSON.stringify(cached.settings) === JSON.stringify(settings)) {
      return cached.configuration;
    }

    const configuration = await discover(settings);
    this.current = { settings, configuration, expiresAt: Date.now() + DISCOVERY_LIFETIME_MS };

    return configuration;
  }
}
