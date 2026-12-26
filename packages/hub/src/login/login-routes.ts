import type { CookieSerializeOptions } from '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActors } from '../audit/audit-constants.ts';
import type { RestApp } from '../http/rest-app.ts';
import { problemSchema, timestamp } from '../http/schemas.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import { ATTEMPT_COOKIE, CALLBACK_PATH, FRESH_LOGIN_MS, SESSION_COOKIE } from './login-constants.ts';
import { loginErrors } from './login-errors.ts';
import type { OwnerLogin, OwnerSession } from './owner-login.ts';

/** Lets only the logged-in owner pass, and only from the pages of the Hub itself. */
type OwnerRequestHook = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/** `__Host-` makes the browser send the cookie only to the Hub, never to the hostname of an MCP. */
const COOKIE_OPTIONS: CookieSerializeOptions = { path: '/', secure: true, httpOnly: true, sameSite: 'lax' };

/** The pages that the browser visits during the login. */
export function registerLoginRoutes(app: RestApp, login: OwnerLogin): void {
  app.get('/auth/login', { schema: { hide: true } }, async (_request, reply) => {
    const { url, attemptCookie } = await login.start();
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
      const session = await login.finish({ code, state, attemptCookie: request.cookies[ATTEMPT_COOKIE] });
      return reply
        .clearCookie(ATTEMPT_COOKIE, COOKIE_OPTIONS)
        .setCookie(SESSION_COOKIE, session, COOKIE_OPTIONS)
        .redirect('/');
    },
  );
}

const sessionSchema = z.object({ userId: z.string(), email: z.string(), authenticatedAt: timestamp });

/** The login of the current browser. */
export function registerSessionRoutes(app: RestApp, login: OwnerLogin): void {
  app.get(
    '/api/v1/session',
    { schema: { tags: ['session'], response: { 200: sessionSchema, 401: problemSchema } } },
    async ({ ownerSession }) => ownerSession!,
  );
  app.delete(
    '/api/v1/session',
    { schema: { tags: ['session'], response: { 200: z.object({ logoutUrl: z.string() }) } } },
    async (request, reply) => {
      const logoutUrl = await login.logoutUrl(request.cookies[SESSION_COOKIE]!);
      return reply.clearCookie(SESSION_COOKIE, COOKIE_OPTIONS).send({ logoutUrl });
    },
  );
}

/** Builds an owner hook that checks the session and requires the Hub origin for non-GET requests. */
export function requireOwner(login: OwnerLogin, hubSettings: HubSettingsStore): OwnerRequestHook {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const session = await login.readSession(request.cookies[SESSION_COOKIE]);
    if (!session) {
      throw loginErrors.loginRequired();
    }
    // Browsers send the origin with every request that can change something, so another website cannot act for the owner.
    if (request.method !== 'GET' && request.headers.origin !== (await hubSettings.find())?.publicUrl) {
      throw loginErrors.wrongOrigin();
    }
    if (session.renewedCookie) {
      reply.setCookie(SESSION_COOKIE, session.renewedCookie, COOKIE_OPTIONS);
    }
    request.ownerSession = session;
    request.actor = auditActors.owner;
  };
}

/** Requires recent browser authentication for sensitive owner changes, except over the trusted local socket (BE-11, BE-43). */
export async function requireFreshLogin({ actor, ownerSession }: FastifyRequest): Promise<void> {
  if (actor === auditActors.localCli) {
    return;
  }
  if (Date.now() - Date.parse(ownerSession!.authenticatedAt) > FRESH_LOGIN_MS) {
    throw loginErrors.freshLoginRequired();
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Who uses an owner route. */
    actor: typeof auditActors.owner | typeof auditActors.localCli | null;
    ownerSession: OwnerSession | null;
  }
}
