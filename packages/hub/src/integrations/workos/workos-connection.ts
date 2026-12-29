import { httpProblemCodes } from '@exposemcp/hub/http/http-constants.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import type {
  FinishLoginInput,
  LoginCheck,
  LoginProvider,
  LoginResult,
  LoginStart,
  StartLoginInput,
} from '@exposemcp/hub/integrations/login-provider.ts';
import { safeProviderError } from '@exposemcp/hub/integrations/provider-error-details.ts';
import type { IntegrationSettings, Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { settingsLogEvents } from '@exposemcp/hub/settings/settings-constants.ts';
import { integrationErrors, setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import { type LogEvent, SECOND_MS } from '@exposemcp/shared';
import { AuthenticationException, OauthException, type User, WorkOS } from '@workos-inc/node';
import { decodeJwt } from 'jose';
import type { Logger } from 'pino';
import { z } from 'zod';
import { FRESH_LOGIN_MAX_AGE_SECONDS, INVALID_GRANT, WORKOS_TIMEOUT_MS, workosLogEvents } from './workos-constants.ts';
import { workosErrors } from './workos-errors.ts';

/** The profile of a WorkOS user, as the users list stores it. */
export interface UserProfile {
  name: string | null;
  pictureUrl: string | null;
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

const metadataSchema = z.looseObject({ issuer: z.string(), jwks_uri: z.string() });

type AuthKitMetadata = z.infer<typeof metadataSchema>;

interface Connection {
  settings: IntegrationSettings<'workos'>;
  sdk: WorkOS;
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
  async finishLogin({
    code,
    codeVerifier,
    requestId,
  }: Pick<FinishLoginInput, 'code' | 'codeVerifier' | 'requestId'>): Promise<LoginResult> {
    const { loginFinished, loginFailed } = workosLogEvents;
    const { userManagement } = await this.sdk();

    try {
      const { user, accessToken, refreshToken } = await userManagement.authenticateWithCode({ code, codeVerifier });

      const { id, email, emailVerified } = loginUserSchema.parse(user);
      const { auth_time: authTime, sid } = decodeJwt(accessToken);
      const authenticatedAtMs =
        typeof authTime === 'number' && Number.isSafeInteger(authTime) && authTime >= 0 ? authTime * SECOND_MS : null;

      const identity = { userId: id, email, emailVerified, ...workOsUserProfile(user), authenticatedAtMs };
      const logoutHint = z.string().min(1).safeParse(sid).data ?? null;
      const result = { identity, refreshToken: refreshTokenSchema.parse(refreshToken), logoutHint };

      this.logger.info({ event: loginFinished.event, requestId }, loginFinished.message);

      return result;
    } catch (cause) {
      const needsAuthentication = cause instanceof AuthenticationException && cause.status === 400;
      const error = needsAuthentication ? safeProviderError(cause) : loginDiagnostics(cause);
      this.logger.warn({ event: loginFailed.event, requestId, error }, loginFailed.message);

      if (isInvalidGrant(cause) || needsAuthentication) {
        throw workosErrors.loginRejected();
      }

      throw workosErrors.unavailable();
    }
  }

  /** Uses the AuthKit session identifier without retaining the access token. */
  async logoutUrl(sessionId: string, returnTo: string): Promise<string> {
    const { userManagement } = await this.sdk();

    return userManagement.getLogoutUrl({ sessionId, returnTo });
  }

  /** Keeps the grant retryable unless WorkOS explicitly rejects the refresh grant. */
  async checkLogin(refreshToken: string, requestId: string, userId?: string): Promise<LoginCheck> {
    const { loginActive, loginRefused, loginCheckFailed } = workosLogEvents;

    try {
      const { userManagement } = await this.sdk();
      const result = await userManagement.authenticateWithRefreshToken({ refreshToken });
      const newest = refreshTokenSchema.parse(result.refreshToken);

      const account = loginUserSchema.safeParse(result.user);
      if (!account.success) {
        const error = loginDiagnostics(account.error);
        this.logger.warn({ event: loginCheckFailed.event, requestId, error }, loginCheckFailed.message);

        return { status: 'active', refreshToken: newest };
      }

      const { id, email, emailVerified } = account.data;
      if (userId !== undefined && id !== userId) {
        this.logger.info({ event: loginRefused.event, requestId }, loginRefused.message);

        return { status: 'refused' };
      }

      const identity = { userId: id, email, emailVerified, ...workOsUserProfile(result.user), authenticatedAtMs: null };

      this.logger.info({ event: loginActive.event, requestId }, loginActive.message);

      return { status: 'active', refreshToken: newest, identity };
    } catch (cause) {
      const error = loginDiagnostics(cause);
      if (isInvalidGrant(cause)) {
        this.logger.info({ event: loginRefused.event, requestId, error }, loginRefused.message);

        return { status: 'refused' };
      }

      this.logger.warn({ event: loginCheckFailed.event, requestId, error }, loginCheckFailed.message);

      if (cause instanceof HttpProblem && cause.code === httpProblemCodes.setupNeeded) {
        throw cause;
      }

      throw workosErrors.unavailable();
    }
  }

  /** Resends an existing pending personal invitation or sends a new one without an organization. */
  async invite(email: string, requestId: string): Promise<'sent'> {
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

      return 'sent';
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

  /** Tests new settings before they are saved (BE-11). */
  async test(settings: IntegrationSettings<'workos'>): Promise<void> {
    try {
      await readMetadata(settings.authkitUrl);

      await this.createSdk(settings).userManagement.listUsers({ limit: 1 });
    } catch (error) {
      this.logger.warn(
        { event: settingsLogEvents.workosTestFailed.event, integration: 'workos', error: loginDiagnostics(error) },
        settingsLogEvents.workosTestFailed.message,
      );

      throw integrationErrors.workosRejectedSettings(error);
    }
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
function workOsUserProfile({ firstName, lastName, profilePictureUrl }: User): UserProfile {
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
