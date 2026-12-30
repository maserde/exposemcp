import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import type {
  FinishLoginInput,
  LoginCheck,
  LoginIdentity,
  LoginProvider,
  LoginResult,
  LoginStart,
  StartLoginInput,
} from '@exposemcp/hub/integrations/login-provider.ts';
import { SECOND_MS } from '@exposemcp/shared';
import * as client from 'openid-client';
import type { Logger } from 'pino';
import { z } from 'zod';
import {
  FRESH_LOGIN_TOLERANCE_SECONDS,
  LOGIN_SCOPE,
  OFFLINE_SCOPE,
  oidcLogEvents,
  PKCE_METHOD,
  REQUEST_TIMEOUT_SECONDS,
} from './oidc-constants.ts';
import { type DiscoveryCache, invalidGrant, type OidcSettings } from './oidc-discovery.ts';
import { isProviderOutage, oidcErrors, safeOidcError } from './oidc-errors.ts';

interface ConnectionOptions {
  settings: OidcSettings;
  discovery: DiscoveryCache;
  logger: Logger;
  offlinePrompt?: 'consent';
  freshPrompt?: 'login';
}

/** Checks when authentication happened relative to this attempt, allowing for clock skew. */
function authenticationTime(claims: client.IDToken, loginStartedAtMs: number | null): number | null {
  const seconds = z.number().int().nonnegative().safeParse(claims.auth_time).data;
  if (loginStartedAtMs === null) {
    return seconds === undefined ? null : seconds * SECOND_MS;
  }

  const earliest = Math.floor(loginStartedAtMs / SECOND_MS) - FRESH_LOGIN_TOLERANCE_SECONDS;
  const latest = Math.floor(Date.now() / SECOND_MS) + FRESH_LOGIN_TOLERANCE_SECONDS;
  if (seconds === undefined || seconds < earliest || seconds > latest) {
    throw oidcErrors.loginIncomplete('recent auth_time');
  }

  return seconds * SECOND_MS;
}

/** Reads verification only for the same email and subject. */
async function readIdentity(
  configuration: client.Configuration,
  claims: Partial<client.IDToken> & Pick<client.IDToken, 'sub'>,
  accessToken: string,
  authenticatedAtMs: number | null,
): Promise<LoginIdentity> {
  let email = claims.email;
  let verified = claims.email_verified === true;
  let name = claims.name;
  let picture = claims.picture;

  const needsUserInfo = email === undefined || claims.email_verified === undefined;
  if (needsUserInfo && configuration.serverMetadata().userinfo_endpoint) {
    const profile = await client.fetchUserInfo(configuration, accessToken, claims.sub);

    name ??= profile.name;
    picture ??= profile.picture;

    if (email === undefined) {
      email = profile.email;
      verified = profile.email_verified === true;
    } else if (profile.email === email) {
      verified = profile.email_verified === true;
    }
  }

  const address = z.email().safeParse(email);
  if (!address.success) {
    throw oidcErrors.loginIncomplete('email');
  }

  return {
    userId: claims.sub,
    email: address.data,
    emailVerified: verified,
    name: z.string().safeParse(name).data ?? null,
    pictureUrl: z.url().safeParse(picture).data ?? null,
    authenticatedAtMs,
  };
}

/** Uses one immutable settings snapshot for each provider operation. */
export class OidcConnection implements LoginProvider {
  private readonly options: ConnectionOptions;

  /** Shares the discovery cache across calls without retaining a previous provider selection. */
  constructor(options: ConnectionOptions) {
    this.options = options;
  }

  /** Resolves the client for the exact configured issuer. */
  private loadConfiguration(): Promise<client.Configuration> {
    return this.options.discovery.get(this.options.settings);
  }

  /** Records only selected diagnostic fields because upstream text may contain credentials. */
  private logFailure(operation: string, cause: unknown, requestId?: string): void {
    const { event, message } = oidcLogEvents.operationFailed;
    this.options.logger.warn({ event, operation, requestId, error: safeOidcError(cause) }, message);
  }

  /** Creates new browser state and a new verifier for every authorization. */
  async startLogin({ redirectUri, freshLogin, requestId }: StartLoginInput): Promise<LoginStart> {
    try {
      const configuration = await this.loadConfiguration();
      const state = client.randomState();
      const codeVerifier = client.randomPKCECodeVerifier();

      const parameters: Record<string, string> = {
        state,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: LOGIN_SCOPE,
        code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: PKCE_METHOD,
      };

      if (configuration.serverMetadata().scopes_supported?.includes(OFFLINE_SCOPE)) {
        parameters.scope += ` ${OFFLINE_SCOPE}`;
        if (this.options.offlinePrompt) {
          parameters.prompt = this.options.offlinePrompt;
        }
      }

      if (freshLogin) {
        parameters.max_age = '0';

        // Keycloak can reuse an SSO session created in the same second as max_age=0.
        if (this.options.freshPrompt) {
          parameters.prompt = this.options.freshPrompt;
        }
      }

      const url = client.buildAuthorizationUrl(configuration, parameters).href;

      const { event, message } = oidcLogEvents.loginStarted;
      this.options.logger.info({ event, requestId }, message);

      return { url, state, codeVerifier };
    } catch (error) {
      this.logFailure('start', error, requestId);
      throw oidcErrors.unavailable();
    }
  }

  /** Requires a signed identity and a renewable grant before creating any local login. */
  async finishLogin(input: FinishLoginInput): Promise<LoginResult> {
    const configuration = await this.loadConfiguration().catch((error: unknown) => {
      this.logFailure('discovery', error, input.requestId);
      throw oidcErrors.unavailable();
    });

    try {
      const tokens = await client.authorizationCodeGrant(configuration, input.callbackUrl, {
        expectedState: input.expectedState,
        pkceCodeVerifier: input.codeVerifier,
        idTokenExpected: true,
      });

      const claims = tokens.claims();
      if (!claims?.sub || !tokens.id_token) {
        throw oidcErrors.loginIncomplete('ID token with sub');
      }

      if (!tokens.refresh_token) {
        throw oidcErrors.loginIncomplete('refresh token');
      }

      const authenticatedAtMs = authenticationTime(claims, input.loginStartedAtMs);
      const identity = await readIdentity(configuration, claims, tokens.access_token, authenticatedAtMs);

      const { event, message } = oidcLogEvents.loginFinished;
      this.options.logger.info({ event, requestId: input.requestId }, message);

      return { identity, refreshToken: tokens.refresh_token, logoutHint: tokens.id_token };
    } catch (error) {
      this.logFailure('exchange', error, input.requestId);

      if (error instanceof HttpProblem && error.status === 502) {
        throw error;
      }

      if (isProviderOutage(error)) {
        throw oidcErrors.unavailable();
      }

      throw oidcErrors.loginIncomplete('authorization response and signed ID token');
    }
  }

  /** Treats only an explicit refusal or a changed subject as permanent. */
  async checkLogin(refreshToken: string, requestId: string, userId: string): Promise<LoginCheck> {
    try {
      const configuration = await this.loadConfiguration();
      const renewed = await client.refreshTokenGrant(configuration, refreshToken);
      const claims = renewed.claims();
      if (renewed.id_token && claims?.sub !== userId) {
        return this.refuse(requestId);
      }

      const replacement = renewed.refresh_token ?? refreshToken;
      const { event, message } = oidcLogEvents.loginRenewed;
      this.options.logger.info({ event, requestId }, message);

      try {
        const identity = await readIdentity(configuration, claims ?? { sub: userId }, renewed.access_token, null);

        return { status: 'active', refreshToken: replacement, identity };
      } catch (error) {
        // UserInfo may fail after rotation. Its response can contain tokens or email addresses.
        this.logFailure('renew-identity', error, requestId);

        const unavailable = !(error instanceof HttpProblem) && isProviderOutage(error);

        return {
          status: 'active',
          refreshToken: replacement,
          identityFailure: unavailable ? 'unavailable' : undefined,
        };
      }
    } catch (error) {
      if (invalidGrant(error)) {
        return this.refuse(requestId);
      }

      this.logFailure('renew', error, requestId);
      throw oidcErrors.unavailable();
    }
  }

  /** Logs the refusal without recording the supplied or returned subject. */
  private refuse(requestId: string): LoginCheck {
    const { event, message } = oidcLogEvents.loginRefused;
    this.options.logger.warn({ event, requestId }, message);

    return { status: 'refused' };
  }

  /** Returns to the Hub directly when the provider offers no logout endpoint. */
  async logoutUrl(logoutHint: string, returnTo: string): Promise<string> {
    const configuration = await this.loadConfiguration();
    if (!configuration.serverMetadata().end_session_endpoint) {
      return returnTo;
    }

    return client.buildEndSessionUrl(configuration, {
      id_token_hint: logoutHint,
      post_logout_redirect_uri: returnTo,
      client_id: this.options.settings.clientId,
    }).href;
  }

  /** Sends invitations without following redirects or exposing provider responses. */
  async invite(email: string, requestId: string, loginUrl: string): Promise<'sent' | 'link_only'> {
    const { settings, logger } = this.options;
    const { event, message } = oidcLogEvents.invitationResolved;
    if (!('invitationUrl' in settings) || !settings.invitationUrl) {
      logger.info({ event, requestId, status: 'link_only' }, message);
      return 'link_only';
    }

    const credentials = Buffer.from(`${settings.clientId}:${settings.clientSecret}`).toString('base64');

    try {
      const response = await fetch(settings.invitationUrl, {
        method: 'POST',
        headers: { authorization: `Basic ${credentials}`, 'content-type': 'application/json' },
        body: JSON.stringify({ email, loginUrl }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_SECONDS * SECOND_MS),
        redirect: 'manual',
      });

      await response.body?.cancel();

      if (response.ok) {
        logger.info({ event, requestId, status: response.status }, message);
        return 'sent';
      }

      logger.warn({ event, requestId, status: response.status }, message);

      if (response.status >= 400 && response.status < 500) {
        throw oidcErrors.invitationRefused();
      }

      throw oidcErrors.unavailable();
    } catch (error) {
      if (error instanceof HttpProblem) {
        throw error;
      }

      this.logFailure('invite', error, requestId);
      throw oidcErrors.unavailable();
    }
  }
}
