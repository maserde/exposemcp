import { httpErrors } from '@exposemcp/hub/http/http-errors.ts';
import { createRestApp } from '@exposemcp/hub/http/rest-app.ts';
import type { WorkOsConnection } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import type { ConsoleLogin } from '@exposemcp/hub/modules/login/console-login.ts';
import {
  consoleSessionHook,
  registerLoginRoutes,
  registerSessionRoutes,
} from '@exposemcp/hub/modules/login/login-routes.ts';
import type { McpAuthorizer } from '@exposemcp/hub/modules/mcp-endpoint/mcp-authorizer.ts';
import type { CallAccess } from '@exposemcp/hub/modules/mcp-endpoint/mcp-endpoint.ts';
import { registerMcpEndpoint } from '@exposemcp/hub/modules/mcp-endpoint/mcp-endpoint.ts';
import { registerOAuthMetadataRoutes } from '@exposemcp/hub/modules/mcp-endpoint/oauth-metadata-routes.ts';
import { registerMeRoutes } from '@exposemcp/hub/modules/me/me-routes.ts';
import type { MeService } from '@exposemcp/hub/modules/me/me-service.ts';
import { AUTHORIZATION_SERVER_METADATA_PATH } from '@exposemcp/hub/modules/oauth/oauth-constants.ts';
import { finishOAuth } from '@exposemcp/hub/modules/oauth/oauth-interactions.ts';
import { registerOAuthRoutes, serveOAuth } from '@exposemcp/hub/modules/oauth/oauth-routes.ts';
import type { OAuthService } from '@exposemcp/hub/modules/oauth/oauth-service.ts';
import type { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import { registerRelayPublicRoutes } from '@exposemcp/hub/modules/relays/relay-routes.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { MAX_MESSAGE_BYTES, RELAY_CONNECTION_PATH } from '@exposemcp/shared';
import websocket from '@fastify/websocket';
import type { FastifyInstance, FastifyRequest, onRouteHookHandler } from 'fastify';
import type { Logger } from 'pino';
import type { WebSocket } from 'ws';
import { type OwnerServices, registerOwnerRoutes } from './owner-routes.ts';
import { serverLogEvents } from './server-constants.ts';

export interface PublicServerOptions extends OwnerServices {
  relays: RelayConnections;
  authorizer: McpAuthorizer;
  workos: WorkOsConnection;
  login: ConsoleLogin;
  oauth: OAuthService;
  me: MeService;
  onPublicRoute?: onRouteHookHandler;
  hubSettings: HubSettingsStore;
  logger: Logger;
}

/** The part of the Hub that is reachable from the internet. */
export function createPublicServer(options: PublicServerOptions): FastifyInstance {
  const { relays, authorizer, workos, login, hubSettings, audit, logger } = options;
  const app = createRestApp(logger);
  if (options.onPublicRoute) {
    app.addHook('onRoute', options.onPublicRoute);
  }
  app.register(websocket, {
    options: { maxPayload: MAX_MESSAGE_BYTES },
    /** RelayConnections logs socket errors; the route logs unexpected handler failures separately. */
    errorHandler(): void {
      // The Relay already handles this error.
    },
    /** Closes all Relays, including sockets that have not yet sent a Relay ID. */
    preClose(this: FastifyInstance, done: () => void): void {
      relays.close();
      for (const socket of this.websocketServer.clients) {
        socket.terminate();
      }
      this.websocketServer.close(done);
    },
  });

  // The plugin must install its request and route hooks before the public routes load.
  app.after(async () => {
    app.addHook('onRequest', async (request, reply) => {
      if (!request.ws) {
        return;
      }
      // Upgrade responses cannot reuse the detached HTTP socket.
      reply.header('connection', 'close');
      const isRelayUpgrade =
        request.method === 'GET' &&
        request.raw.url === RELAY_CONNECTION_PATH &&
        request.headers.upgrade?.toLowerCase() === 'websocket';
      if (!isRelayUpgrade) {
        throw httpErrors.addressNotFound();
      }
    });

    app.get('/health', { schema: { hide: true } }, async () => ({ status: 'ok' }));

    registerMcpEndpoint(app as unknown as FastifyInstance, {
      relays,
      authorize: (request: FastifyRequest): Promise<CallAccess> => authorizer.authorize(request),
      audit,
      activity: options.activity,
      logger,
    });
    registerOAuthMetadataRoutes(app as unknown as FastifyInstance, authorizer, workos);

    /** The hostnames of MCPs never offer the login or the API of the Hub. Before the setup, the hostname is not known. */
    const isHubHost = async (hostname: string): Promise<boolean> => {
      const settings = await hubSettings.find();
      return !settings || new URL(settings.publicUrl).hostname === hostname.toLowerCase();
    };
    // This path also serves legacy WorkOS discovery on an exposed MCP until L3.
    app.get(AUTHORIZATION_SERVER_METADATA_PATH, { schema: { hide: true } }, async (request, reply) => {
      if (await isHubHost(request.hostname)) {
        return serveOAuth(options.oauth, request, reply);
      }
      await authorizer.findMcp(request);
      return workos.authorizationServerMetadata();
    });
    app.register(async (hub) => {
      hub.addHook('onRequest', async ({ hostname }) => {
        if (!(await isHubHost(hostname))) {
          throw httpErrors.addressNotFound();
        }
      });
      hub.route({
        method: 'GET',
        url: RELAY_CONNECTION_PATH,
        schema: { hide: true },
        /** Keeps the regular HTTP response identical to a missing address. */
        async handler(): Promise<never> {
          throw httpErrors.addressNotFound();
        },
        /** Starts Relay authentication immediately and logs unexpected handler failures. */
        async wsHandler(socket: WebSocket, request: FastifyRequest): Promise<void> {
          try {
            await relays.accept(socket);
          } catch (error) {
            const { event, message } = serverLogEvents.relayConnectionFailed;
            request.log.error({ event, error }, message);
            socket.terminate();
          }
        },
      });
      registerRelayPublicRoutes(hub, options.relayService, audit);
      registerOAuthRoutes(hub, options.oauth);
      registerLoginRoutes(hub, login, (request, reply, callback) =>
        finishOAuth(options.oauth, request, reply, callback),
      );
      hub.register(async (shared) => {
        shared.addHook('onRequest', consoleSessionHook(login, hubSettings));
        registerSessionRoutes(shared, login);
      });
      hub.register(async (listed) => {
        listed.addHook('onRequest', consoleSessionHook(login, hubSettings, 'user'));
        registerMeRoutes(listed, options.me);
      });
      hub.register(async (owner) => {
        owner.addHook('onRequest', consoleSessionHook(login, hubSettings, 'management'));
        registerOwnerRoutes(owner, options);
      });
    });
  });
  return app as unknown as FastifyInstance;
}
