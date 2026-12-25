import type { CookieSerializeOptions } from '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpProblem } from '../http/problem.ts';
import type { RestApp } from '../http/rest-app.ts';
import { problemSchema, timestamp } from '../http/schemas.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import { CALLBACK_PATH, type OwnerLogin, type OwnerSession } from './owner-login.ts';

/** `__Host-` makes the browser send the cookie only to the Hub, never to the hostname of an MCP. */
const SESSION_COOKIE = '__Host-hub_session';
const ATTEMPT_COOKIE = '__Host-hub_login';
const COOKIE_OPTIONS: CookieSerializeOptions = { path: '/', secure: true, httpOnly: true, sameSite: 'lax' };
const FRESH_LOGIN_MS = 10 * 60_000;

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
        throw new HttpProblem(400, 'login_failed', 'The login was cancelled or did not work. Start again.');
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

/** Lets only the logged-in owner pass, and only from the pages of the Hub itself. */
export function requireOwner(login: OwnerLogin, hubSettings: HubSettingsStore) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const session = await login.readSession(request.cookies[SESSION_COOKIE]);
    if (!session) {
      throw new HttpProblem(401, 'unauthenticated', 'Log in first.');
    }
    // Browsers send the origin with every request that can change something, so another website cannot act for the owner.
    if (request.method !== 'GET' && request.headers.origin !== (await hubSettings.find())?.publicUrl) {
      throw new HttpProblem(403, 'wrong_origin', 'This request did not come from the pages of the Hub.');
    }
    if (session.renewedCookie) {
      reply.setCookie(SESSION_COOKIE, session.renewedCookie, COOKIE_OPTIONS);
    }
    request.ownerSession = session;
    request.actor = 'owner';
  };
}

/** A change of a secret needs a login from the last minutes (BE-11). The local socket has no login, and is trusted (BE-43). */
export async function requireFreshLogin({ actor, ownerSession }: FastifyRequest): Promise<void> {
  if (actor === 'local_cli') {
    return;
  }
  if (Date.now() - Date.parse(ownerSession!.authenticatedAt) > FRESH_LOGIN_MS) {
    throw new HttpProblem(403, 'fresh_login_needed', 'Log in again before you change a secret.');
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Who uses an owner route. */
    actor: 'owner' | 'local_cli' | null;
    ownerSession: OwnerSession | null;
  }
}
