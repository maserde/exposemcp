import { auditActors } from '@exposemcp/hub/audit/audit-constants.ts';
import { actionSchema } from '@exposemcp/hub/http/actions.ts';
import { sessionRoleSchema } from '@exposemcp/hub/http/console-session.ts';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { problemSchema, timestamp } from '@exposemcp/hub/http/schemas.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import type { CookieSerializeOptions } from '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ConsoleLogin } from './console-login.ts';
import { saveLogin } from './console-session-store.ts';
import { ATTEMPT_COOKIE, CALLBACK_PATH, SESSION_CHECK_INTERVAL_MS, SESSION_COOKIE } from './login-constants.ts';
import { loginErrors } from './login-errors.ts';

/** Checks a console session before the route parses or validates the request. */
type SessionRequestHook = (request: FastifyRequest) => Promise<void>;

/** `__Host-` makes the browser send the cookie only to the Hub, never to the hostname of an MCP. */
const COOKIE_OPTIONS: CookieSerializeOptions = { path: '/', secure: true, httpOnly: true, sameSite: 'lax' };

const callbackSchema = z.object({
  code: z.string().optional(),
  state: z.string().default(''),
  error: z.unknown().optional(),
});

export type LoginCallbackQuery = z.infer<typeof callbackSchema>;

/** Returns every callback parameter without trusting the incoming host or dropping repeated values. */
export function loginCallbackParameters(request: FastifyRequest): URLSearchParams {
  const separator = request.url.indexOf('?');

  return new URLSearchParams(separator < 0 ? '' : request.url.slice(separator + 1));
}

/** Completes matched OAuth attempts before the console session plugin runs on the shared callback. */
export function registerClientCallback(
  app: RestApp,
  finishClient: (request: FastifyRequest, reply: FastifyReply, callback: LoginCallbackQuery) => Promise<boolean>,
): void {
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.url !== CALLBACK_PATH) {
      return;
    }
    const callback = callbackSchema.safeParse(request.query);
    if (callback.success && (await finishClient(request, reply, callback.data))) {
      return reply;
    }
  });
}

/** Registers the browser login after client callbacks have been handled. */
export function registerLoginRoutes(app: RestApp, login: ConsoleLogin): void {
  app.get('/auth/login', { schema: { hide: true } }, async ({ id }, reply) => {
    const { url, attemptCookie } = await login.start(id);

    return reply.setCookie(ATTEMPT_COOKIE, attemptCookie, COOKIE_OPTIONS).redirect(url);
  });

  app.get(CALLBACK_PATH, { schema: { hide: true, querystring: callbackSchema } }, async (request, reply) => {
    const { code, state } = request.query;
    if (!code) {
      throw loginErrors.loginCancelledOrFailed();
    }

    const session = await login.finish({
      query: loginCallbackParameters(request),
      code,
      state,
      attemptCookie: request.cookies[ATTEMPT_COOKIE],
      requestId: request.id,
    });

    await saveLogin(request, session);

    return reply.clearCookie(ATTEMPT_COOKIE, COOKIE_OPTIONS).redirect('/');
  });
}

const sessionSchema = z.object({
  userId: z.string(),
  email: z.string(),
  authenticatedAt: timestamp,
  role: sessionRoleSchema,
  customRole: z.object({ id: z.string(), name: z.string() }).nullable(),
  actions: z.array(actionSchema).readonly(),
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
      const { logoutHint } = request.session.login!;
      await request.session.destroy();
      reply.clearCookie(SESSION_COOKIE, COOKIE_OPTIONS);

      const logoutUrl = await login.logoutUrl(logoutHint, request.id);

      return reply.send({ logoutUrl });
    },
  );
}

/** Builds a console hook that checks the session, origin and route access before validation. */
export function consoleSessionHook(
  login: ConsoleLogin,
  hubSettings: HubSettingsStore,
  access?: 'user' | 'management',
): SessionRequestHook {
  return async (request: FastifyRequest): Promise<void> => {
    const { login: payload, checkedAt, sessionId } = request.session;
    if (!payload || !checkedAt) {
      throw loginErrors.loginRequired();
    }

    const isLogout = request.method === 'DELETE' && request.routeOptions.url === '/api/v1/session';
    const needsCheck = Date.now() - Date.parse(checkedAt) >= SESSION_CHECK_INTERVAL_MS;
    if (needsCheck && !isLogout && !(await login.checkLogin(sessionId, request.id))) {
      throw loginErrors.loginRequired();
    }

    const session = await login.readSession(payload);
    if (!session) {
      throw loginErrors.loginRequired();
    }
    // Browsers send the origin with every request that can change something, so another website cannot act for a signed-in person.
    if (request.method !== 'GET' && request.headers.origin !== (await hubSettings.find())?.publicUrl) {
      throw loginErrors.wrongOrigin();
    }
    if (access === 'user' && session.role !== 'user') {
      throw loginErrors.userRequired();
    }
    if (access === 'management' && session.role !== 'owner') {
      const { action } = request.routeOptions.config;
      if (action === undefined || action === 'owner_only') {
        throw loginErrors.ownerRequired();
      }
      if (!session.actions.includes(action)) {
        throw loginErrors.actionRequired(action);
      }
    }

    request.consoleSession = session;
    request.actor = auditActors[session.role];
  };
}
