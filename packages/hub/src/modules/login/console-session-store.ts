import { AsyncLocalStorage } from 'node:async_hooks';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import { Signer } from '@fastify/cookie';
import fastifySession, { type SessionStore } from '@fastify/session';
import type { FastifyRequest, Session } from 'fastify';
import type { ConsoleSessionRepository, SessionPayload } from './console-session-repository.ts';
import { loginLogEvents, SESSION_CLEANUP_INTERVAL_MS, SESSION_COOKIE } from './login-constants.ts';
import { loginErrors } from './login-errors.ts';

declare module 'fastify' {
  interface Session {
    login?: SessionPayload;
    checkedAt?: string;
  }
}

type StoreCallback = Parameters<SessionStore['set']>[2];

type ReadCallback = Parameters<SessionStore['get']>[1];

/** Lets Fastify create, load and delete browser sessions without updating stored logins. */
function sessionStore(records: ConsoleSessionRepository): SessionStore {
  return {
    /** Creates a row only after successful admission. */
    set(sessionId: string, session: Session, done: StoreCallback): void {
      if (!session.login) {
        done(loginErrors.loginRequired());
        return;
      }

      records.create(sessionId, session.login).then(() => done(), done);
    },

    /** Restores only live, authenticated sessions. */
    get(sessionId: string, done: ReadCallback): void {
      records.find(sessionId).then((current) => {
        if (!current) {
          return done(null, null);
        }

        const session: Session = {
          cookie: { originalMaxAge: null },
          login: current.payload,
          checkedAt: current.checkedAt,
        };

        done(null, session);
      }, done);
    },

    /** Fastify requires this method, but only ConsoleLogin.checkLogin may update a stored session. */
    compareAndSet(_sessionId: string, _expectedGeneration: string, _session: Session, done: StoreCallback): void {
      done(loginErrors.sessionChanged());
    },

    /** Deletes one browser without touching the other logins of the same person. */
    destroy(sessionId: string, done: StoreCallback): void {
      records.remove(sessionId).then(() => done(), done);
    },
  };
}

/** Supplies the current setup password to Fastify's synchronous signer, isolated per request. */
export async function registerConsoleSessions(
  app: RestApp,
  sessionPasswords: WeakMap<FastifyRequest, string>,
  records: ConsoleSessionRepository,
): Promise<void> {
  const signers = new AsyncLocalStorage<Signer>();

  app.addHook('onRequest', (request, _reply, done) => {
    const password = sessionPasswords.get(request);
    if (!password) {
      if (!request.cookies[SESSION_COOKIE] && request.routeOptions.url?.startsWith('/api/v1/')) {
        done(loginErrors.loginRequired());
        return;
      }

      return done(setupNeededErrors.hubNotSetUp());
    }

    signers.run(new Signer(password), done);
  });

  await app.register(fastifySession, {
    secret: {
      sign: (value) => signers.getStore()!.sign(value),
      unsign: (value) => signers.getStore()!.unsign(value),
    },
    cookieName: SESSION_COOKIE,
    cookie: { secure: true, httpOnly: true, sameSite: 'lax', path: '/' },
    saveUninitialized: false,
    rolling: false,
    store: sessionStore(records),
  });

  const timer = setInterval(() => {
    records.deleteExpired().catch((error: unknown) => {
      const { event, message } = loginLogEvents.cleanupFailed;
      app.log.error({ event, error }, message);
    });
  }, SESSION_CLEANUP_INTERVAL_MS).unref();

  app.addHook('onClose', async () => {
    clearInterval(timer);
  });
}

/** Starts a fresh store key because Fastify regenerate retains the previous store identifier. */
export async function saveLogin(request: FastifyRequest, login: SessionPayload): Promise<void> {
  if (request.session.isPersisted()) {
    await request.session.destroy();
    await new Promise<void>((resolve, reject) => {
      request.server.decryptSession('', request, (error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
  }

  // The previous cookie must not trigger a second Set-Cookie on a TLS-terminating proxy.
  delete request.cookies[SESSION_COOKIE];
  request.session.login = login;

  try {
    await request.session.save();
  } catch (error) {
    // Avoid an automatic second insert on the error response.
    delete request.session.login;
    throw error;
  }
}
