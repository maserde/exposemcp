import { isIP } from 'node:net';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { oauthLogEvents, oauthRoutes, RECORD_CLEANUP_INTERVAL_MS } from './oauth-constants.ts';
import { oauthErrors, SERVER_ERROR } from './oauth-errors.ts';
import { registerInteractions } from './oauth-interactions.ts';
import type { OAuthService } from './oauth-service.ts';
import { RegistrationLimit } from './registration-limit.ts';

/** Supplies canonical tunnel headers without trusting client-supplied forwarding data. */
function prepareProviderRequest(service: OAuthService, request: FastifyRequest, issuer: string): void {
  service.track(request.raw, request.id);
  request.raw.headers['x-forwarded-proto'] = 'https';
  request.raw.headers['x-forwarded-host'] = new URL(issuer).host;
  delete request.raw.headers['x-forwarded-for'];
}

/** Transfers the untouched body stream and response to the protocol library. */
export async function serveOAuth(service: OAuthService, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const { provider } = await service.current();
  prepareProviderRequest(service, request, provider.issuer);
  request.raw.headers.accept = request.url.startsWith(oauthRoutes.authorization) ? 'text/html' : 'application/json';

  reply.hijack();
  reply.raw.setHeader('x-request-id', request.id);

  try {
    await provider.callback()(request.raw, reply.raw);
  } catch (error) {
    service.log('error', oauthLogEvents.unexpectedError, service.requestContext(request.raw), error);
    if (!reply.raw.headersSent) {
      reply.raw.writeHead(500, { 'content-type': 'application/json' });
      reply.raw.end(JSON.stringify({ error: SERVER_ERROR }));
    } else {
      reply.raw.destroy();
    }
  }
}

/** Avoids overlapping cleanup jobs and waits for the last one before closing storage. */
function scheduleCleanup(hub: RestApp, service: OAuthService, limits: RegistrationLimit): void {
  let cleanup: Promise<void> | undefined;
  const timer = setInterval(() => {
    limits.prune();
    if (cleanup) {
      return;
    }

    cleanup = service.options.records
      .cleanup()
      .catch((error: unknown) =>
        service.log('error', oauthLogEvents.unexpectedError, { requestId: 'oauth-cleanup' }, error),
      )
      .finally(() => {
        cleanup = undefined;
      });
  }, RECORD_CLEANUP_INTERVAL_MS).unref();

  hub.addHook('onClose', async () => {
    clearInterval(timer);
    await cleanup;
  });
}

/** Groups alternate IPv6 spellings under the same registration limit. */
function registrationAddress(request: FastifyRequest): string {
  const forwarded = request.headers['cf-connecting-ip'];
  const address =
    typeof forwarded === 'string' && isIP(forwarded) ? forwarded : (request.raw.socket.remoteAddress ?? '');

  return isIP(address) === 6 ? new URL(`https://[${address}]`).hostname : address;
}

/** Installs only the enabled endpoints under the existing Hub hostname guard. */
export function registerOAuthRoutes(hub: RestApp, service: OAuthService): void {
  const limits = new RegistrationLimit();
  scheduleCleanup(hub, service, limits);

  hub.register(async (browser) => {
    browser.addHook('onRequest', async (request) =>
      prepareProviderRequest(service, request, (await service.current()).provider.issuer),
    );

    registerInteractions(browser, service);
  });

  hub.register(async (app) => {
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', (_request, _stream, done) => done(null, undefined));
    const options = { schema: { hide: true } };

    for (const path of [oauthRoutes.authorization, `${oauthRoutes.authorization}/:uid`, oauthRoutes.jwks]) {
      app.get(path, options, async (request, reply) => serveOAuth(service, request, reply));
    }

    for (const path of [oauthRoutes.token, oauthRoutes.revocation, oauthRoutes.registration]) {
      app.post(path, options, async (request, reply) => {
        if (path === oauthRoutes.registration && !limits.accept(registrationAddress(request))) {
          service.log('warn', oauthLogEvents.registrationLimited, { requestId: request.id });
          return reply.code(429).send(oauthErrors.registrationRateLimited());
        }

        return serveOAuth(service, request, reply);
      });
    }
  });
}
