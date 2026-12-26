import type { CookieSerializeOptions } from '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActors } from '../audit/audit-constants.ts';
import type { RestApp } from '../http/rest-app.ts';
import { problemSchema, timestamp } from '../http/schemas.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import { type ConsoleLogin, type ConsoleSession, type SessionRole, sessionRoleSchema } from './console-login.ts';
import { ATTEMPT_COOKIE, CALLBACK_PATH, FRESH_LOGIN_MS, SESSION_COOKIE } from './login-constants.ts';
import { loginErrors } from './login-errors.ts';

/** Checks a console session before the route parses or validates the request. */
type SessionRequestHook = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/** `__Host-` makes the browser send the cookie only to the Hub, never to the hostname of an MCP. */
const COOKIE_OPTIONS: CookieSerializeOptions = { path: '/', secure: true, httpOnly: true, sameSite: 'lax' };

/** The pages that the browser visits during the login. */
export function registerLoginRoutes(app: RestApp, login: ConsoleLogin): void {
  app.get('/auth/login', { schema: { hide: true } }, async ({ id }, reply) => {
    const { url, attemptCookie } = await login.start(id);
    return reply.setCookie(ATTEMPT_COOKIE, attemptCookie, COOKIE_OPTIONS).redirect(url);
  });
  app.get(
    CALLBACK_PATH,
    { schema: { hide: true, querystring: z.object({ code: z.string().optional(), state: z.string().default('') }) } },
    async (request, reply) => {
      const { code, state } = request.query;
      if (!code) {
        throw loginErrors.loginCancelledOrFailed();
      }
      const session = await login.finish({
        code,
        state,
        attemptCookie: request.cookies[ATTEMPT_COOKIE],
        requestId: request.id,
      });
      return reply
        .clearCookie(ATTEMPT_COOKIE, COOKIE_OPTIONS)
        .setCookie(SESSION_COOKIE, session, COOKIE_OPTIONS)
        .redirect('/');
    },
  );
}

const sessionSchema = z.object({
  userId: z.string(),
  email: z.string(),
  authenticatedAt: timestamp,
  role: sessionRoleSchema,
});

/** The login of the current browser. */
export function registerSessionRoutes(app: RestApp, login: ConsoleLogin): void {
  app.get(
    '/api/v1/session',
    { schema: { tags: ['session'], response: { 200: sessionSchema, 401: problemSchema } } },
    async ({ consoleSession }) => consoleSession!,
  );
  app.delete(
    '/api/v1/session',
    { schema: { tags: ['session'], response: { 200: z.object({ logoutUrl: z.string() }) } } },
    async (request, reply) => {
      const logoutUrl = await login.logoutUrl(
        request.consoleSession!.renewedCookie ?? request.cookies[SESSION_COOKIE]!,
      );
      return reply.clearCookie(SESSION_COOKIE, COOKIE_OPTIONS).send({ logoutUrl });
    },
  );
}

/** Builds a console hook that enforces the session, origin and optional role before route handling. */
export function consoleSessionHook(
  login: ConsoleLogin,
  hubSettings: HubSettingsStore,
  requiredRole?: SessionRole,
): SessionRequestHook {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const session = await login.readSession(request.cookies[SESSION_COOKIE]);
    if (!session) {
      throw loginErrors.loginRequired();
    }
    // Browsers send the origin with every request that can change something, so another website cannot act for a signed-in person.
    if (request.method !== 'GET' && request.headers.origin !== (await hubSettings.find())?.publicUrl) {
      throw loginErrors.wrongOrigin();
    }
    if (requiredRole && session.role !== requiredRole) {
      throw requiredRole === 'owner' ? loginErrors.ownerRequired() : loginErrors.userRequired();
    }
    if (session.renewedCookie) {
      reply.setCookie(SESSION_COOKIE, session.renewedCookie, COOKIE_OPTIONS);
    }
    request.consoleSession = session;
    request.actor = auditActors[session.role];
  };
}

/** Requires recent browser authentication for sensitive owner changes, except over the trusted local socket (BE-11, BE-43). */
export async function requireFreshLogin({ actor, consoleSession }: FastifyRequest): Promise<void> {
  if (actor === auditActors.localCli) {
    return;
  }
  if (Date.now() - Date.parse(consoleSession!.authenticatedAt) > FRESH_LOGIN_MS) {
    throw loginErrors.freshLoginRequired();
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Who is making an authenticated console or local socket request. */
    actor: (typeof auditActors)[SessionRole | 'localCli'] | null;
    consoleSession: ConsoleSession | null;
  }
}
