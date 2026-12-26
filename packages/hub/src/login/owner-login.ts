import { timingSafeEqual } from 'node:crypto';
import { SECOND_MS } from '@exposemcp/shared';
import type {
  AuthenticateWithSessionCookieFailedResponse,
  AuthenticateWithSessionCookieSuccessResponse,
} from '@workos-inc/node';
import { decodeJwt } from 'jose';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Encryption } from '../settings/encryption.ts';
import type { HubSettings, HubSettingsStore } from '../settings/hub-settings.ts';
import { setupErrors } from '../setup/setup-errors.ts';
import type { WorkOsConnection } from '../workos/workos-connection.ts';
import { workosErrors } from '../workos/workos-errors.ts';
import { CALLBACK_PATH, LOGIN_TIME_LIMIT_MS, loginLogEvents } from './login-constants.ts';
import { loginErrors } from './login-errors.ts';

interface LoginStart {
  url: string;
  attemptCookie: string;
}

interface LoginCallback {
  code: string;
  state: string;
  attemptCookie: string | undefined;
}

type WorkOsSessionResult = AuthenticateWithSessionCookieFailedResponse | AuthenticateWithSessionCookieSuccessResponse;

const attemptSchema = z.object({ state: z.string(), codeVerifier: z.string(), startedAt: z.number() });

export interface OwnerSession {
  userId: string;
  email: string;
  /** When the owner last entered the login, not when the session was renewed. */
  authenticatedAt: string;
  /** A new cookie value, when the session was renewed. */
  renewedCookie: string | null;
}

export interface OwnerLoginOptions {
  hubSettings: HubSettingsStore;
  encryption: Encryption;
  workos: WorkOsConnection;
  logger: Logger;
}

/** Google login of the owner through WorkOS (BE-10). The session is sealed in the cookie by the official SDK. */
export class OwnerLogin {
  private readonly options: OwnerLoginOptions;

  constructor(options: OwnerLoginOptions) {
    this.options = options;
  }

  /** Returns the address of the login page, and a cookie that connects the answer to this browser. */
  async start(): Promise<LoginStart> {
    const { publicUrl } = await this.settings();
    const sdk = await this.options.workos.sdk();
    // No login hint: everybody can open this address, so it must not show the email of the owner.
    const { url, state, codeVerifier } = await sdk.userManagement.getAuthorizationUrlWithPKCE({
      provider: 'GoogleOAuth',
      redirectUri: publicUrl + CALLBACK_PATH,
    });
    return {
      url,
      attemptCookie: await this.options.encryption.encrypt(
        JSON.stringify({ state, codeVerifier, startedAt: Date.now() }),
      ),
    };
  }

  /** Finishes the login, and returns the value of the session cookie. */
  async finish({ code, state, attemptCookie }: LoginCallback): Promise<string> {
    const settings = await this.settings();
    const attempt = await this.readAttempt(attemptCookie);
    if (!attempt || !isEqual(attempt.state, state) || Date.now() - attempt.startedAt > LOGIN_TIME_LIMIT_MS) {
      throw loginErrors.loginExpired();
    }
    const { userManagement } = await this.options.workos.sdk();
    const { user, sealedSession } = await userManagement
      .authenticateWithCode({
        code,
        codeVerifier: attempt.codeVerifier,
        session: { sealSession: true, cookiePassword: settings.sessionPassword },
      })
      .catch((error: unknown) => {
        this.options.logger.error(
          { event: loginLogEvents.loginFailed.event, error },
          loginLogEvents.loginFailed.message,
        );
        throw loginErrors.workosRejectedLogin();
      });
    const isOwner =
      settings.ownerUserId === null
        ? user.emailVerified && user.email.toLowerCase() === settings.ownerEmail
        : user.id === settings.ownerUserId;
    if (!isOwner || !sealedSession) {
      this.options.logger.warn(
        { event: loginLogEvents.loginRefused.event, userId: user.id, email: user.email },
        loginLogEvents.loginRefused.message,
      );
      throw loginErrors.ownerRequired();
    }
    if (settings.ownerUserId === null) {
      await this.options.hubSettings.saveOwnerUserId(user.id);
    }
    this.options.logger.info(
      { event: loginLogEvents.loginFinished.event, userId: user.id },
      loginLogEvents.loginFinished.message,
    );
    return sealedSession;
  }

  /** Returns null when the cookie is missing, or no longer valid. */
  async readSession(cookie: string | undefined): Promise<OwnerSession | null> {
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
    if (!current.authenticated || current.user.id !== ownerUserId) {
      return null;
    }
    const { auth_time: authTime } = decodeJwt(current.accessToken);
    return {
      userId: current.user.id,
      email: current.user.email,
      authenticatedAt: new Date(Number(authTime ?? 0) * SECOND_MS).toISOString(),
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
  private async readAttempt(cookie: string | undefined): Promise<z.infer<typeof attemptSchema> | null> {
    if (!cookie) {
      return null;
    }
    try {
      return attemptSchema.parse(JSON.parse(await this.options.encryption.decrypt(cookie)));
    } catch (error) {
      this.options.logger.warn(
        { event: loginLogEvents.loginCookieInvalid.event, error },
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

/** Compares login state values using a timing-safe comparison for equal-length byte sequences. */
function isEqual(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}
