import { timingSafeEqual } from 'node:crypto';
import { decodeJwt } from 'jose';
import type { Logger } from 'pino';
import { z } from 'zod';
import { HttpProblem } from '../http/problem.ts';
import type { Encryption } from '../settings/encryption.ts';
import type { HubSettings, HubSettingsStore } from '../settings/hub-settings.ts';
import type { WorkOsConnection } from '../workos/workos-connection.ts';

export const CALLBACK_PATH = '/auth/callback';
const LOGIN_TIME_LIMIT_MS = 10 * 60_000;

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
  readonly #options: OwnerLoginOptions;

  constructor(options: OwnerLoginOptions) {
    this.#options = options;
  }

  /** Returns the address of the login page, and a cookie that connects the answer to this browser. */
  async start(): Promise<{ url: string; attemptCookie: string }> {
    const { publicUrl } = await this.#settings();
    const sdk = await this.#options.workos.sdk();
    // No login hint: everybody can open this address, so it must not show the email of the owner.
    const { url, state, codeVerifier } = await sdk.userManagement.getAuthorizationUrlWithPKCE({
      provider: 'GoogleOAuth',
      redirectUri: publicUrl + CALLBACK_PATH,
    });
    return {
      url,
      attemptCookie: await this.#options.encryption.encrypt(
        JSON.stringify({ state, codeVerifier, startedAt: Date.now() }),
      ),
    };
  }

  /** Finishes the login, and returns the value of the session cookie. */
  async finish({
    code,
    state,
    attemptCookie,
  }: {
    code: string;
    state: string;
    attemptCookie: string | undefined;
  }): Promise<string> {
    const settings = await this.#settings();
    const attempt = await this.#readAttempt(attemptCookie);
    if (!attempt || !isEqual(attempt.state, state) || Date.now() - attempt.startedAt > LOGIN_TIME_LIMIT_MS) {
      throw new HttpProblem(400, 'login_expired', 'This login is no longer valid. Start again.');
    }
    const { userManagement } = await this.#options.workos.sdk();
    const { user, sealedSession } = await userManagement
      .authenticateWithCode({
        code,
        codeVerifier: attempt.codeVerifier,
        session: { sealSession: true, cookiePassword: settings.sessionPassword },
      })
      .catch((error: unknown) => {
        this.#options.logger.error({ event: 'login_failed', error }, 'WorkOS did not accept the login');
        throw new HttpProblem(502, 'login_failed', 'WorkOS did not accept the login. Start again.');
      });
    const isOwner =
      settings.ownerUserId === null
        ? user.emailVerified && user.email.toLowerCase() === settings.ownerEmail
        : user.id === settings.ownerUserId;
    if (!isOwner || !sealedSession) {
      this.#options.logger.warn(
        { event: 'login_refused', userId: user.id, email: user.email },
        'Refused the login of a user who is not the owner',
      );
      throw new HttpProblem(403, 'not_the_owner', 'Only the owner of this Hub can log in.');
    }
    if (settings.ownerUserId === null) {
      await this.#options.hubSettings.saveOwnerUserId(user.id);
    }
    this.#options.logger.info({ event: 'login_finished', userId: user.id }, 'The owner logged in');
    return sealedSession;
  }

  /** Returns null when the cookie is missing, or no longer valid. */
  async readSession(cookie: string | undefined): Promise<OwnerSession | null> {
    if (!cookie) {
      return null;
    }
    const { ownerUserId, sessionPassword } = await this.#settings();
    const { userManagement } = await this.#options.workos.sdk();
    const open = (sessionData: string) =>
      userManagement.loadSealedSession({ sessionData, cookiePassword: sessionPassword }).authenticate();
    let current = await open(cookie);
    let renewedCookie: string | null = null;
    if (!current.authenticated && current.reason === 'invalid_jwt') {
      renewedCookie = await this.#renew(cookie, sessionPassword);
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
      authenticatedAt: new Date(Number(authTime ?? 0) * 1000).toISOString(),
      renewedCookie,
    };
  }

  /** The access token inside the cookie works only for a few minutes. Returns null when the session has ended. */
  async #renew(sessionData: string, cookiePassword: string): Promise<string | null> {
    const { userManagement } = await this.#options.workos.sdk();
    const renewed = await userManagement.loadSealedSession({ sessionData, cookiePassword }).refresh({ cookiePassword });
    if (!renewed.authenticated && renewed.retryable) {
      throw new HttpProblem(503, 'integration_unavailable', 'WorkOS cannot be reached at the moment. Try again later.');
    }
    return renewed.authenticated ? (renewed.sealedSession ?? null) : null;
  }

  /** Returns the address that also ends the session at WorkOS. */
  async logoutUrl(cookie: string): Promise<string> {
    const { publicUrl, sessionPassword } = await this.#settings();
    const { userManagement } = await this.#options.workos.sdk();
    return userManagement
      .loadSealedSession({ sessionData: cookie, cookiePassword: sessionPassword })
      .getLogoutUrl({ returnTo: publicUrl });
  }

  async #readAttempt(cookie: string | undefined): Promise<z.infer<typeof attemptSchema> | null> {
    if (!cookie) {
      return null;
    }
    try {
      return attemptSchema.parse(JSON.parse(await this.#options.encryption.decrypt(cookie)));
    } catch (error) {
      this.#options.logger.warn({ event: 'login_cookie_invalid', error }, 'The login cookie could not be read');
      return null;
    }
  }

  async #settings(): Promise<HubSettings> {
    const settings = await this.#options.hubSettings.find();
    if (!settings) {
      throw new HttpProblem(503, 'setup_needed', 'The Hub is not set up yet. Run "hub setup" in the Hub container.');
    }
    return settings;
  }
}

function isEqual(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}
