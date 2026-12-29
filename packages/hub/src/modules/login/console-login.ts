import { timingSafeEqual } from 'node:crypto';
import { actionSchema, expandSavedActions } from '@exposemcp/hub/http/actions.ts';
import type { ConsoleSession, SessionRole } from '@exposemcp/hub/http/console-session.ts';
import { httpProblemCodes } from '@exposemcp/hub/http/http-constants.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import type { LoginIdentity, LoginProvider } from '@exposemcp/hub/integrations/login-provider.ts';
import type { UserRepository } from '@exposemcp/hub/modules/users/user-repository.ts';
import type { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import type { HubSettings, HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import { SECOND_MS } from '@exposemcp/shared';
import type { Logger } from 'pino';
import { z } from 'zod';
import { type ConsoleSessionRepository, type SessionPayload, sessionDigest } from './console-session-repository.ts';
import { LoginChecks } from './login-checks.ts';
import {
  CALLBACK_PATH,
  LOGIN_TIME_LIMIT_MS,
  loginLogEvents,
  loginRefusalReasons,
  SESSION_CHECK_INTERVAL_MS,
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

const attemptSchema = z.object({ state: z.string(), codeVerifier: z.string(), startedAt: z.number() });
type LoginRefusalReason = (typeof loginRefusalReasons)[keyof typeof loginRefusalReasons];

export interface ConsoleLoginOptions {
  users: UserRepository;
  hubSettings: HubSettingsStore;
  encryption: Encryption;
  provider: LoginProvider;
  sessions: ConsoleSessionRepository;
  logger: Logger;
}

/** Admits console users and rechecks their provider login independently of local permissions. */
export class ConsoleLogin {
  private readonly options: ConsoleLoginOptions;
  private readonly checks = new LoginChecks();

  /** Supplies the shared repositories and login provider. */
  constructor(options: ConsoleLoginOptions) {
    this.options = options;
  }

  /** Returns the address of the login page, and a cookie that connects the answer to this browser. */
  async start(requestId: string): Promise<LoginStart> {
    const { publicUrl } = await this.settings();
    const { url, state, codeVerifier } = await this.options.provider.startLogin({
      freshLogin: true,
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

  /** Returns only the fields needed for an admitted browser login. */
  async finish({ code, state, attemptCookie, requestId }: LoginCallback): Promise<SessionPayload> {
    const settings = await this.settings();
    const attempt = await this.readAttempt(attemptCookie, requestId);
    if (!attempt || !isEqual(attempt.state, state) || Date.now() - attempt.startedAt > LOGIN_TIME_LIMIT_MS) {
      throw loginErrors.loginExpired();
    }

    const { identity, refreshToken, logoutHint } = await this.options.provider
      .finishLogin({ code, codeVerifier: attempt.codeVerifier, requestId })
      .catch((error: unknown) => {
        // The provider logs exchange failures. Only the callback maps outages to the original 502.
        if (error instanceof HttpProblem && error.status === 503 && error.code !== httpProblemCodes.setupNeeded) {
          throw loginErrors.exchangeFailed();
        }
        throw error;
      });
    const role = await this.admit(identity, settings, requestId);
    const { userId, email, authenticatedAtMs } = identity;
    this.options.logger.info(
      { event: loginLogEvents.loginFinished.event, requestId, userId, role },
      loginLogEvents.loginFinished.message,
    );
    return { userId, email, authenticatedAtMs, refreshToken, logoutHint };
  }

  /** Admits the owner first or a listed person who authenticated no earlier than their entry. */
  private async admit(user: LoginIdentity, settings: HubSettings, requestId: string): Promise<SessionRole> {
    const { hubSettings, users } = this.options;
    const email = user.email.toLowerCase();
    const { userId, authenticatedAtMs } = user;
    if (userId === settings.ownerUserId) {
      return 'owner';
    }
    if (settings.ownerUserId === null && user.emailVerified && email === settings.ownerEmail) {
      await hubSettings.saveOwnerUserId(userId);
      return 'owner';
    }

    let linked = await users.findLinked(userId);
    if (!linked) {
      if (!user.emailVerified) {
        this.refuse(requestId, userId, loginRefusalReasons.unverifiedEmail);
      }
      const candidate = await users.findLoginCandidate(email);
      if (candidate?.loginUserId === null) {
        if (!coversUserEntry(authenticatedAtMs, candidate.createdAt)) {
          this.refuse(requestId, userId, loginRefusalReasons.staleAuthentication);
        }
        if (await users.link(candidate.id, userId, user.name, user.pictureUrl)) {
          return 'user';
        }
      }
      // Another login or a first MCP client may have linked this account in the meantime.
      linked = await users.findLinked(userId);
      if (!linked) {
        const reasons = loginRefusalReasons;
        if (!candidate) {
          return this.refuse(requestId, userId, reasons.unlistedEmail);
        }
        const reason = candidate.loginUserId === null ? reasons.linkLost : reasons.linkedToAnotherAccount;
        return this.refuse(requestId, userId, reason);
      }
    }
    if (!coversUserEntry(authenticatedAtMs, linked.createdAt)) {
      this.refuse(requestId, userId, loginRefusalReasons.staleAuthentication);
    }
    await users.updateProfile(linked.id, userId, user);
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

  /** Resolves permissions again for each request, using the original sign-in time. */
  async readSession({ userId, email, authenticatedAtMs }: SessionPayload): Promise<ConsoleSession | null> {
    const { ownerUserId } = await this.settings();
    const role: SessionRole = userId === ownerUserId ? 'owner' : 'user';
    const linked = role === 'user' ? await this.options.users.findConsoleIdentity(userId) : undefined;
    if (role === 'user' && (!linked || !coversUserEntry(authenticatedAtMs, linked.createdAt))) {
      return null;
    }
    return {
      role,
      actions: role === 'owner' ? actionSchema.options.toSorted() : expandSavedActions(linked?.savedActions ?? []),
      customRole: linked?.customRole ?? null,
      listedUserId: linked?.id ?? null,
      userId,
      email,
      authenticatedAt: new Date(authenticatedAtMs ?? 0).toISOString(),
    };
  }

  /** Re-reads inside the shared check so a late waiter never submits a stale token. */
  checkLogin(sessionId: string, requestId: string): Promise<boolean> {
    return this.checks.run(sessionDigest(sessionId), async () => {
      const { sessions, provider } = this.options;
      const current = await sessions.find(sessionId);
      if (!current) {
        return false;
      }
      if (Date.now() - Date.parse(current.checkedAt) < SESSION_CHECK_INTERVAL_MS) {
        return true;
      }

      const result = await provider.checkLogin(current.payload.refreshToken, requestId);
      if (result.status === 'refused') {
        await sessions.remove(sessionId);
        return false;
      }
      return sessions.checked(sessionId, current, result.refreshToken);
    });
  }

  /** Falls back to the Hub after local deletion if provider logout is unavailable. */
  async logoutUrl(logoutHint: string | null, requestId: string): Promise<string> {
    const { publicUrl } = await this.settings();
    if (!logoutHint) {
      return publicUrl;
    }

    try {
      return (await this.options.provider.logoutUrl(logoutHint, publicUrl)) ?? publicUrl;
    } catch (cause) {
      const { event, message } = loginLogEvents.logoutFailed;
      this.options.logger.warn({ event, requestId, error: loginDiagnostics(cause) }, message);
      return publicUrl;
    }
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
        { event: loginLogEvents.loginCookieInvalid.event, requestId, error: loginDiagnostics(error) },
        loginLogEvents.loginCookieInvalid.message,
      );
      return null;
    }
  }

  /** Returns the saved Hub settings or throws when setup has not completed. */
  private async settings(): Promise<HubSettings> {
    const settings = await this.options.hubSettings.find();
    if (!settings) {
      throw setupNeededErrors.hubNotSetUp();
    }
    return settings;
  }
}

/** Omits free text because parsing and logout errors can echo cookies or provider tokens. */
function loginDiagnostics(cause: unknown): object {
  if (!(cause instanceof Error)) {
    return { name: typeof cause };
  }
  const code = 'code' in cause ? cause.code : undefined;
  return { name: cause.name, code };
}

/** Rounds the entry time down to whole seconds so a login in the same second is accepted. */
function coversUserEntry(authenticatedAtMs: number | null, createdAt: string): boolean {
  const createdSecond = Math.floor(Date.parse(createdAt) / SECOND_MS) * SECOND_MS;
  return authenticatedAtMs !== null && authenticatedAtMs >= createdSecond;
}

/** Compares login state values using a timing-safe comparison for equal-length byte sequences. */
function isEqual(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}
