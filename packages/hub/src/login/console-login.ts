import { timingSafeEqual } from 'node:crypto';
import { SECOND_MS } from '@exposemcp/shared';
import type {
  AuthenticateWithSessionCookieFailedResponse,
  AuthenticateWithSessionCookieSuccessResponse,
  User,
} from '@workos-inc/node';
import { decodeJwt } from 'jose';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { UserRepository } from '../access/user-repository.ts';
import type { Encryption } from '../settings/encryption.ts';
import type { HubSettings, HubSettingsStore } from '../settings/hub-settings.ts';
import { setupErrors } from '../setup/setup-errors.ts';
import { type WorkOsConnection, workOsUserProfile } from '../workos/workos-connection.ts';
import { workosErrors } from '../workos/workos-errors.ts';
import {
  CALLBACK_PATH,
  EMAIL_IN_PROVIDER_MESSAGE,
  LOGIN_MAX_AGE_SECONDS,
  LOGIN_TIME_LIMIT_MS,
  loginLogEvents,
  loginRefusalReasons,
} from './login-constants.ts';
import { loginErrors } from './login-errors.ts';

interface LoginStart {
  url: string;
  attemptCookie: string;
}

interface LoginCallback {
  code: string;
  state: string;
  attemptCookie: string | undefined;
  requestId: string;
}

type WorkOsSessionResult = AuthenticateWithSessionCookieFailedResponse | AuthenticateWithSessionCookieSuccessResponse;

const attemptSchema = z.object({ state: z.string(), codeVerifier: z.string(), startedAt: z.number() });
const providerErrorSchema = z.object({
  name: z.string().optional(),
  code: z.string().optional(),
  status: z.number().optional(),
  message: z.string().optional(),
  requestID: z.string().optional(),
  pendingAuthenticationToken: z.string().optional(),
});
type ProviderError = Omit<z.infer<typeof providerErrorSchema>, 'pendingAuthenticationToken'>;

export const sessionRoleSchema = z.enum(['owner', 'user']);
export type SessionRole = z.infer<typeof sessionRoleSchema>;
type LoginRefusalReason = (typeof loginRefusalReasons)[keyof typeof loginRefusalReasons];

export interface ConsoleSession {
  role: SessionRole;
  userId: string;
  email: string;
  /** When the person last authenticated, not when the session was renewed. */
  authenticatedAt: string;
  /** A new cookie value, when the session was renewed. */
  renewedCookie: string | null;
}

export interface ConsoleLoginOptions {
  users: UserRepository;
  hubSettings: HubSettingsStore;
  encryption: Encryption;
  workos: WorkOsConnection;
  logger: Logger;
}

/** AuthKit console login with sessions sealed by the official WorkOS SDK (BE-65). */
export class ConsoleLogin {
  private readonly options: ConsoleLoginOptions;

  /** Supplies the shared repositories and WorkOS integration for console login. */
  constructor(options: ConsoleLoginOptions) {
    this.options = options;
  }

  /** Returns the address of the login page, and a cookie that connects the answer to this browser. */
  async start(requestId: string): Promise<LoginStart> {
    const { publicUrl } = await this.settings();
    const sdk = await this.options.workos.sdk();
    // No login hint: everybody can open this address, so it must not show the email of the owner.
    const { url, state, codeVerifier } = await sdk.userManagement.getAuthorizationUrlWithPKCE({
      provider: 'authkit',
      maxAge: LOGIN_MAX_AGE_SECONDS,
      redirectUri: publicUrl + CALLBACK_PATH,
    });
    this.options.logger.info(
      { event: loginLogEvents.loginStarted.event, requestId },
      loginLogEvents.loginStarted.message,
    );
    return {
      url,
      attemptCookie: await this.options.encryption.encrypt(
        JSON.stringify({ state, codeVerifier, startedAt: Date.now() }),
      ),
    };
  }

  /** Finishes the login, and returns the value of the session cookie. */
  async finish({ code, state, attemptCookie, requestId }: LoginCallback): Promise<string> {
    const settings = await this.settings();
    const attempt = await this.readAttempt(attemptCookie, requestId);
    if (!attempt || !isEqual(attempt.state, state) || Date.now() - attempt.startedAt > LOGIN_TIME_LIMIT_MS) {
      throw loginErrors.loginExpired();
    }
    const { userManagement } = await this.options.workos.sdk();
    const { user, accessToken, sealedSession } = await userManagement
      .authenticateWithCode({
        code,
        codeVerifier: attempt.codeVerifier,
        session: { sealSession: true, cookiePassword: settings.sessionPassword },
      })
      .catch((error: unknown) => {
        this.options.logger.error(
          { event: loginLogEvents.loginFailed.event, requestId, error: safeProviderError(error) },
          loginLogEvents.loginFailed.message,
        );
        throw loginErrors.workosRejectedLogin();
      });
    if (!sealedSession) {
      this.options.logger.error(
        { event: loginLogEvents.sessionUnavailable.event, requestId },
        loginLogEvents.sessionUnavailable.message,
      );
      throw loginErrors.workosRejectedLogin();
    }
    const role = await this.admit(user, loginTimeMs(accessToken), settings, requestId);
    this.options.logger.info(
      { event: loginLogEvents.loginFinished.event, requestId, userId: user.id, role },
      loginLogEvents.loginFinished.message,
    );
    return sealedSession;
  }

  /** Admits the owner first or a listed person who authenticated no earlier than their entry. */
  private async admit(
    user: User,
    authenticatedAtMs: number | null,
    settings: HubSettings,
    requestId: string,
  ): Promise<SessionRole> {
    const { hubSettings, users } = this.options;
    const email = user.email.toLowerCase();
    if (user.id === settings.ownerUserId) {
      return 'owner';
    }
    if (settings.ownerUserId === null && user.emailVerified && email === settings.ownerEmail) {
      await hubSettings.saveOwnerUserId(user.id);
      return 'owner';
    }
    const profile = workOsUserProfile(user);
    let linked = await users.findLinked(user.id);
    if (!linked) {
      if (!user.emailVerified) {
        this.refuse(requestId, user.id, loginRefusalReasons.unverifiedEmail);
      }
      const candidate = await users.findLoginCandidate(email);
      if (candidate?.workosUserId === null) {
        if (!coversUserEntry(authenticatedAtMs, candidate.createdAt)) {
          this.refuse(requestId, user.id, loginRefusalReasons.staleAuthentication);
        }
        if (await users.link(candidate.id, user.id, profile.name, profile.pictureUrl)) {
          return 'user';
        }
      }
      // Another login or a first MCP client may have linked this account in the meantime.
      linked = await users.findLinked(user.id);
      if (!linked) {
        const reasons = loginRefusalReasons;
        return this.refuse(
          requestId,
          user.id,
          !candidate
            ? reasons.unlistedEmail
            : candidate.workosUserId === null
              ? reasons.linkLost
              : reasons.linkedToAnotherAccount,
        );
      }
    }
    if (!coversUserEntry(authenticatedAtMs, linked.createdAt)) {
      this.refuse(requestId, user.id, loginRefusalReasons.staleAuthentication);
    }
    await users.updateProfile(linked.id, user.id, profile);
    return 'user';
  }

  /** Keeps the refusal reason in the log without exposing list membership to the browser. */
  private refuse(requestId: string, userId: string, reason: LoginRefusalReason): never {
    this.options.logger.warn(
      { event: loginLogEvents.loginRefused.event, requestId, userId, reason },
      loginLogEvents.loginRefused.message,
    );
    throw loginErrors.loginNotAllowed();
  }

  /** Returns null when the cookie is missing, or no longer valid. */
  async readSession(cookie: string | undefined): Promise<ConsoleSession | null> {
    if (!cookie) {
      return null;
    }
    const { ownerUserId, sessionPassword } = await this.settings();
    const { userManagement } = await this.options.workos.sdk();
    /** Authenticates the supplied WorkOS session cookie using the current Hub session password. */
    const open = (sessionData: string): Promise<WorkOsSessionResult> =>
      userManagement.loadSealedSession({ sessionData, cookiePassword: sessionPassword }).authenticate();
    let current = await open(cookie);
    let renewedCookie: string | null = null;
    if (!current.authenticated && current.reason === 'invalid_jwt') {
      renewedCookie = await this.renew(cookie, sessionPassword);
      if (!renewedCookie) {
        return null;
      }
      current = await open(renewedCookie);
    }
    if (!current.authenticated) {
      return null;
    }
    const userId = current.user.id;
    const role: SessionRole = userId === ownerUserId ? 'owner' : 'user';
    const authenticatedAtMs = loginTimeMs(current.accessToken);
    if (role === 'user') {
      const linked = await this.options.users.findLinked(userId);
      if (!linked || !coversUserEntry(authenticatedAtMs, linked.createdAt)) {
        return null;
      }
    }
    return {
      role,
      userId,
      email: current.user.email,
      authenticatedAt: new Date(authenticatedAtMs ?? 0).toISOString(),
      renewedCookie,
    };
  }

  /** Renews the WorkOS session cookie, returning null on refusal or throwing for retryable failures. */
  private async renew(sessionData: string, cookiePassword: string): Promise<string | null> {
    const { userManagement } = await this.options.workos.sdk();
    const renewed = await userManagement.loadSealedSession({ sessionData, cookiePassword }).refresh({ cookiePassword });
    if (!renewed.authenticated && renewed.retryable) {
      throw workosErrors.unavailable();
    }
    return renewed.authenticated ? (renewed.sealedSession ?? null) : null;
  }

  /** Returns the address that also ends the session at WorkOS. */
  async logoutUrl(cookie: string): Promise<string> {
    const { publicUrl, sessionPassword } = await this.settings();
    const { userManagement } = await this.options.workos.sdk();
    return userManagement
      .loadSealedSession({ sessionData: cookie, cookiePassword: sessionPassword })
      .getLogoutUrl({ returnTo: publicUrl });
  }

  /** Reads a login attempt from the cookie, returning null when it is absent or invalid. */
  private async readAttempt(
    cookie: string | undefined,
    requestId: string,
  ): Promise<z.infer<typeof attemptSchema> | null> {
    if (!cookie) {
      return null;
    }
    try {
      return attemptSchema.parse(JSON.parse(await this.options.encryption.decrypt(cookie)));
    } catch (error) {
      this.options.logger.warn(
        { event: loginLogEvents.loginCookieInvalid.event, requestId, error },
        loginLogEvents.loginCookieInvalid.message,
      );
      return null;
    }
  }

  /** Returns the saved Hub settings or throws when setup has not completed. */
  private async settings(): Promise<HubSettings> {
    const settings = await this.options.hubSettings.find();
    if (!settings) {
      throw setupErrors.hubNotSetUp();
    }
    return settings;
  }
}

/** Reads the authentication time from the WorkOS access token in milliseconds. */
function loginTimeMs(accessToken: string): number | null {
  const { auth_time: authTime } = decodeJwt(accessToken);
  return typeof authTime === 'number' && Number.isSafeInteger(authTime) && authTime >= 0 ? authTime * SECOND_MS : null;
}

/** Rounds the entry time down to whole seconds so a login in the same second is accepted. */
function coversUserEntry(authenticatedAtMs: number | null, createdAt: string): boolean {
  const createdSecond = Math.floor(Date.parse(createdAt) / SECOND_MS) * SECOND_MS;
  return authenticatedAtMs !== null && authenticatedAtMs >= createdSecond;
}

/** Keeps WorkOS diagnostics while stripping the pending token and any email from its message. */
function safeProviderError(error: unknown): ProviderError | undefined {
  const parsed = providerErrorSchema.safeParse(error);
  if (!parsed.success) {
    return undefined;
  }
  const { pendingAuthenticationToken, message, ...details } = parsed.data;
  const withoutToken = pendingAuthenticationToken
    ? message?.replaceAll(pendingAuthenticationToken, '[Redacted]')
    : message;
  return { ...details, message: withoutToken?.replace(EMAIL_IN_PROVIDER_MESSAGE, '[Redacted]') };
}

/** Compares login state values using a timing-safe comparison for equal-length byte sequences. */
function isEqual(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}
