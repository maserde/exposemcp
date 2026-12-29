import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import type {
  FinishLoginInput,
  LoginCheck,
  LoginProvider,
  LoginResult,
  LoginStart,
  StartLoginInput,
} from '@exposemcp/hub/integrations/login-provider.ts';
import type { IntegrationSettings, Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { settingsLogEvents } from '@exposemcp/hub/settings/settings-constants.ts';
import { integrationErrors, setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import { type LogEvent, SECOND_MS } from '@exposemcp/shared';
import { AuthenticationException, OauthException, type User, WorkOS } from '@workos-inc/node';
import { createRemoteJWKSet, decodeJwt, errors, jwtVerify } from 'jose';
import type { Logger } from 'pino';
import { z } from 'zod';
import {
  FRESH_LOGIN_MAX_AGE_SECONDS,
  INVALID_GRANT,
  MAX_CLIENT_PAGES,
  MCP_TOKEN_CLOCK_TOLERANCE_SECONDS,
  WORKOS_CLIENT_PAGE_SIZE,
  WORKOS_TIMEOUT_MS,
  workosLogEvents,
} from './workos-constants.ts';
import { safeProviderError } from './workos-error-details.ts';
import { workosErrors } from './workos-errors.ts';

/** The profile of a WorkOS user, as the users list stores it. */
export interface UserProfile {
  name: string | null;
  pictureUrl: string | null;
}

export interface AuthKitMcpIdentity {
  userId: string;
  clientId: string;
  issuedAt: string | null;
}

interface AuthKitProfile {
  email: string;
  emailVerified: boolean;
  name: string | null;
  pictureUrl: string | null;
}

interface WorkOsClientApp {
  name: string;
  redirectUris: string[];
}

/** Another address of the WorkOS API. Only used in tests. */
export interface WorkOsApi {
  apiHostname: string;
  port: number;
  https: boolean;
}

const refreshTokenSchema = z.string().min(1);
const loginUserSchema = z.object({
  id: z.string().min(1),
  email: z.string().min(1),
  emailVerified: z.boolean(),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  profilePictureUrl: z.string().nullish(),
});

const clientAppsSchema = z.object({
  data: z.array(
    z.object({
      client_id: z.string(),
      name: z.string(),
      redirect_uris: z.array(z.object({ uri: z.string() })).nullish(),
    }),
  ),
  list_metadata: z.object({ after: z.string().nullish() }),
});

const metadataSchema = z.looseObject({ issuer: z.string(), jwks_uri: z.string() });

type AuthKitMetadata = z.infer<typeof metadataSchema>;

interface Connection {
  settings: IntegrationSettings<'workos'>;
  sdk: WorkOS;
  keys: ReturnType<typeof createRemoteJWKSet>;
}

/** Everything that the Hub asks WorkOS. The settings can change while the Hub runs. */
export class WorkOsConnection implements LoginProvider {
  private readonly integrations: Integrations;
  private readonly api: WorkOsApi | undefined;
  private readonly logger: Logger;
  private current: Connection | undefined;

  constructor(integrations: Integrations, logger: Logger, api?: WorkOsApi) {
    this.integrations = integrations;
    this.logger = logger;
    this.api = api;
  }

  /** The official SDK, set up with the current settings. */
  async sdk(): Promise<WorkOS> {
    return (await this.connect()).sdk;
  }

  /** Returns the AuthKit URL from the current WorkOS configuration. */
  async authkitUrl(): Promise<string> {
    return (await this.connect()).settings.authkitUrl;
  }

  /** Checks a token that AuthKit issued for exactly one MCP. Returns null if the token is not valid. */
  async verifyMcpToken(token: string, audience: string, requestId: string): Promise<AuthKitMcpIdentity | null> {
    const { settings, keys } = await this.connect();
    try {
      const { payload } = await jwtVerify(token, keys, {
        algorithms: ['RS256'],
        issuer: settings.authkitUrl,
        audience,
        clockTolerance: MCP_TOKEN_CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['exp', 'sub', 'client_id'],
      });
      // Tokens for AI agents come from the same issuer, but they do not belong to a person.
      if (payload.sub_profile === 'ai_agent') {
        return null;
      }
      const { sub: userId, client_id: clientId } = payload;
      if (typeof userId !== 'string' || !userId || typeof clientId !== 'string' || !clientId) {
        this.logger.info(
          { event: workosLogEvents.tokenIdentityClaimsInvalid.event, audience, requestId },
          workosLogEvents.tokenIdentityClaimsInvalid.message,
        );
        return null;
      }
      const issuedAt = typeof payload.iat === 'number' ? new Date(payload.iat * SECOND_MS).toJSON() : null;
      return { userId, clientId, issuedAt };
    } catch (error) {
      if (!isInvalidToken(error)) {
        throw this.unavailable(workosLogEvents.tokenCheckFailed, error);
      }
      this.logger.info(
        { event: workosLogEvents.tokenRefused.event, audience, requestId, error },
        workosLogEvents.tokenRefused.message,
      );
      return null;
    }
  }

  /** Reads and validates the authorization server metadata for the configured AuthKit URL. */
  async authorizationServerMetadata(): Promise<Record<string, unknown>> {
    return this.ask(workosLogEvents.metadataReadFailed, async ({ settings }) => readMetadata(settings.authkitUrl));
  }

  /** Finds the name and the redirect addresses of a client app, so the owner can check them (BE-09). */
  async findClientApp(clientId: string): Promise<WorkOsClientApp | null> {
    return this.ask(workosLogEvents.clientAppsReadFailed, async ({ sdk }) => {
      let after: string | undefined;
      for (let page = 0; page < MAX_CLIENT_PAGES; page++) {
        // The SDK has no option for `registration_types`, and leaves out these clients without it.
        const { data: body } = await sdk.get('/connect/applications', {
          query: {
            registration_types: 'dynamic',
            limit: WORKOS_CLIENT_PAGE_SIZE,
            order: 'desc',
            ...(after && { after }),
          },
        });
        const { data, list_metadata } = clientAppsSchema.parse(body);
        const app = data.find(({ client_id }) => client_id === clientId);
        if (app) {
          return { name: app.name, redirectUris: (app.redirect_uris ?? []).map(({ uri }) => uri) };
        }
        if (!list_metadata.after) {
          return null;
        }
        after = list_metadata.after;
      }
      return null;
    });
  }

  /** Reads the verified email and the public profile used for the first local link. */
  async findUser(userId: string): Promise<AuthKitProfile> {
    return this.ask(workosLogEvents.userReadFailed, async ({ sdk }) => {
      const user = await sdk.userManagement.getUser(userId);
      return { email: user.email, emailVerified: user.emailVerified, ...workOsUserProfile(user) };
    });
  }

  /** Creates an AuthKit PKCE challenge and optionally forces a fresh sign-in. */
  async startLogin({ redirectUri, freshLogin }: StartLoginInput): Promise<LoginStart> {
    const { loginStarted, loginStartFailed } = workosLogEvents;
    const { userManagement } = await this.sdk();
    try {
      const result = await userManagement.getAuthorizationUrlWithPKCE({
        provider: 'authkit',
        redirectUri,
        ...(freshLogin && { maxAge: FRESH_LOGIN_MAX_AGE_SECONDS }),
      });
      this.logger.info({ event: loginStarted.event }, loginStarted.message);
      return result;
    } catch (cause) {
      throw this.unavailable(loginStartFailed, loginDiagnostics(cause));
    }
  }

  /** Exchanges a code and its verifier without creating a console session. */
  async finishLogin({ code, codeVerifier, requestId }: FinishLoginInput): Promise<LoginResult> {
    const { loginFinished, loginFailed } = workosLogEvents;
    const { userManagement } = await this.sdk();
    try {
      const { user, accessToken, refreshToken } = await userManagement.authenticateWithCode({ code, codeVerifier });
      const { id, email, emailVerified } = loginUserSchema.parse(user);
      const { auth_time: authTime } = decodeJwt(accessToken);
      const authenticatedAtMs =
        typeof authTime === 'number' && Number.isSafeInteger(authTime) && authTime >= 0 ? authTime * SECOND_MS : null;
      const identity = { userId: id, email, emailVerified, ...workOsUserProfile(user), authenticatedAtMs };
      const result = { identity, refreshToken: refreshTokenSchema.parse(refreshToken) };
      this.logger.info({ event: loginFinished.event, requestId }, loginFinished.message);
      return result;
    } catch (cause) {
      this.logger.warn({ event: loginFailed.event, requestId, error: loginDiagnostics(cause) }, loginFailed.message);
      const needsAuthentication = cause instanceof AuthenticationException && cause.status === 400;
      if (isInvalidGrant(cause) || needsAuthentication) {
        throw workosErrors.loginRejected();
      }
      throw workosErrors.unavailable();
    }
  }

  /** Keeps the grant retryable unless WorkOS explicitly rejects the refresh grant. */
  async checkLogin(refreshToken: string, requestId: string): Promise<LoginCheck> {
    const { loginActive, loginRefused, loginCheckFailed } = workosLogEvents;
    try {
      const { userManagement } = await this.sdk();
      const result = await userManagement.authenticateWithRefreshToken({ refreshToken });
      const newest = refreshTokenSchema.parse(result.refreshToken);
      this.logger.info({ event: loginActive.event, requestId }, loginActive.message);
      return { status: 'active', refreshToken: newest };
    } catch (cause) {
      const error = loginDiagnostics(cause);
      if (isInvalidGrant(cause)) {
        this.logger.info({ event: loginRefused.event, requestId, error }, loginRefused.message);
        return { status: 'refused' };
      }
      this.logger.warn({ event: loginCheckFailed.event, requestId, error }, loginCheckFailed.message);
      throw workosErrors.unavailable();
    }
  }

  /** Resends an existing pending personal invitation or sends a new one without an organization. */
  async invite(email: string, requestId: string): Promise<void> {
    const { invitationStarted, invitationSent, invitationFailed } = workosLogEvents;
    this.logger.info({ event: invitationStarted.event, requestId }, invitationStarted.message);
    try {
      const { userManagement } = await this.sdk();
      const list = await userManagement.listInvitations({ email });
      const pending = (await list.autoPagination()).find(
        (invitation) =>
          invitation.state === 'pending' &&
          invitation.organizationId === null &&
          invitation.email.toLowerCase() === email,
      );
      if (pending) {
        await userManagement.resendInvitation(pending.id);
      } else {
        await userManagement.sendInvitation({ email });
      }
      this.logger.info({ event: invitationSent.event, requestId, resent: Boolean(pending) }, invitationSent.message);
    } catch (cause) {
      const error = safeProviderError(cause);
      this.logger.warn({ event: invitationFailed.event, requestId, error }, invitationFailed.message);
      if (cause instanceof HttpProblem) {
        throw cause;
      }
      const status = error?.status;
      if (status === undefined || status === 429 || status >= 500) {
        throw workosErrors.unavailable();
      }
      throw workosErrors.invitationRefused(status === 401 || status === 403 ? 502 : 422, error?.message || undefined);
    }
  }

  /** Revokes each authorized WorkOS application matching one of the client's registration IDs. */
  async disconnectApplications(userId: string, clientIds: ReadonlySet<string>, requestId: string): Promise<void> {
    const { userManagement } = await this.sdk();
    try {
      const list = await userManagement.listAuthorizedApplications(userId);
      for (const { application } of await list.autoPagination()) {
        if (clientIds.has(application.clientId)) {
          await userManagement.deleteAuthorizedApplication(userId, application.id).catch((cause: unknown) => {
            if (safeProviderError(cause)?.status !== 404) {
              throw cause;
            }
          });
        }
      }
    } catch (cause) {
      const event = workosLogEvents.disconnectApplicationsFailed;
      this.logger.warn({ event: event.event, requestId, error: safeProviderError(cause) }, event.message);
      throw workosErrors.unavailable();
    }
  }

  /** Tests new settings before they are saved (BE-11). */
  async test(settings: IntegrationSettings<'workos'>): Promise<void> {
    try {
      await readMetadata(settings.authkitUrl);
      await this.createSdk(settings).userManagement.listUsers({ limit: 1 });
    } catch (error) {
      this.logger.warn(
        { event: settingsLogEvents.workosTestFailed.event, integration: 'workos', error },
        settingsLogEvents.workosTestFailed.message,
      );
      throw integrationErrors.workosRejectedSettings(error);
    }
  }

  /** Runs a WorkOS operation and turns remote failures into the Hub's integration-unavailable error. */
  private async ask<T>(failure: LogEvent, run: (connection: Connection) => Promise<T>): Promise<T> {
    const connection = await this.connect();
    return run(connection).catch((error: unknown) => {
      throw this.unavailable(failure, error);
    });
  }

  /** Reuses the WorkOS connection until the saved settings change, and throws when WorkOS is not configured. */
  private async connect(): Promise<Connection> {
    const settings = await this.integrations.find('workos');
    if (!settings) {
      throw setupNeededErrors.workosNotSetUp();
    }
    if (this.current && JSON.stringify(this.current.settings) === JSON.stringify(settings)) {
      return this.current;
    }
    this.current = {
      settings,
      sdk: this.createSdk(settings),
      keys: createRemoteJWKSet(new URL('/oauth2/jwks', settings.authkitUrl), { timeoutDuration: WORKOS_TIMEOUT_MS }),
    };
    return this.current;
  }

  /** Creates a WorkOS SDK client with the Hub timeout and any supplied endpoint override. */
  private createSdk({ apiKey, clientId }: IntegrationSettings<'workos'>): WorkOS {
    return new WorkOS({ apiKey, clientId, timeout: WORKOS_TIMEOUT_MS, ...this.api });
  }

  /** Logs the underlying WorkOS failure and returns the public integration-unavailable error. */
  private unavailable(logEvent: LogEvent, error: unknown): HttpProblem {
    this.logger.error({ event: logEvent.event, error }, logEvent.message);
    return workosErrors.unavailable();
  }
}

/** Only an OAuth bad request can conclusively invalidate a grant. */
function isInvalidGrant(cause: unknown): boolean {
  return cause instanceof OauthException && cause.status === 400 && cause.error === INVALID_GRANT;
}

/** Omits free text because a provider can echo the code or refresh token in its description. */
function loginDiagnostics(cause: unknown): ReturnType<typeof safeProviderError> {
  // DOMException has a numeric code, unlike SDK errors.
  const error = safeProviderError(cause instanceof DOMException ? { name: cause.name } : cause);
  if (error) {
    delete error.message;
  }
  return error;
}

/** Maps the WorkOS SDK profile to the fields stored in the users list. */
export function workOsUserProfile({ firstName, lastName, profilePictureUrl }: User): UserProfile {
  const name = [firstName, lastName].filter(Boolean).join(' ');
  return { name: name || null, pictureUrl: profilePictureUrl ?? null };
}

/** Fetches and validates AuthKit metadata, requiring its issuer to match the configured URL. */
async function readMetadata(authkitUrl: string): Promise<AuthKitMetadata> {
  const response = await fetch(new URL('/.well-known/oauth-authorization-server', authkitUrl), {
    signal: AbortSignal.timeout(WORKOS_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw workosErrors.authKitRejectedRequest(response.status);
  }
  const metadata = metadataSchema.parse(await response.json());
  // Tokens name this address as their issuer, so a different one would refuse every token later.
  if (metadata.issuer !== authkitUrl) {
    throw workosErrors.authKitIssuerMismatch(metadata.issuer);
  }
  return metadata;
}

/** All other errors mean that the keys of AuthKit could not be read. */
function isInvalidToken(error: unknown): boolean {
  return [
    errors.JWTClaimValidationFailed,
    errors.JWTExpired,
    errors.JWTInvalid,
    errors.JWSInvalid,
    errors.JWSSignatureVerificationFailed,
    errors.JWKSNoMatchingKey,
    errors.JOSEAlgNotAllowed,
  ].some((type) => error instanceof type);
}
