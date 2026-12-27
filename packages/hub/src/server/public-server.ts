import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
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
import type { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import { registerRelayPublicRoutes } from '@exposemcp/hub/modules/relays/relay-routes.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { MAX_MESSAGE_BYTES, RELAY_CONNECTION_PATH } from '@exposemcp/shared';
import type { FastifyInstance, FastifyRequest, onRouteHookHandler } from 'fastify';
import type { Logger } from 'pino';
import { WebSocketServer } from 'ws';
import { type OwnerServices, registerOwnerRoutes } from './owner-routes.ts';
import { serverLogEvents } from './server-constants.ts';

export interface PublicServerOptions extends OwnerServices {
  relays: RelayConnections;
  authorizer: McpAuthorizer;
  workos: WorkOsConnection;
  login: ConsoleLogin;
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
  app.register(async (hub) => {
    hub.addHook('onRequest', async ({ hostname }) => {
      if (!(await isHubHost(hostname))) {
        throw httpErrors.addressNotFound();
      }
    });
    registerRelayPublicRoutes(hub, options.relayService, audit);
    registerLoginRoutes(hub, login);
    hub.register(async (shared) => {
      shared.addHook('onRequest', consoleSessionHook(login, hubSettings));
      registerSessionRoutes(shared, login);
    });
    hub.register(async (listed) => {
      listed.addHook('onRequest', consoleSessionHook(login, hubSettings, 'user'));
      registerMeRoutes(listed, options.me);
    });
    hub.register(async (owner) => {
      owner.addHook('onRequest', consoleSessionHook(login, hubSettings, 'owner'));
      registerOwnerRoutes(owner, options);
    });
  });

  const webSockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  /** Upgrades the Relay connection path on the Hub hostname and refuses other WebSocket requests. */
  const connect = async (request: IncomingMessage, socket: Socket, head: Buffer): Promise<void> => {
    const hostname = new URL(`http://${request.headers.host}`).hostname;
    if (request.url !== RELAY_CONNECTION_PATH || !(await isHubHost(hostname))) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    webSockets.handleUpgrade(request, socket, head, (webSocket) => void relays.accept(webSocket));
  };
  app.server.on('upgrade', (request, socket, head) => {
    connect(request, socket as Socket, head).catch((error: unknown) => {
      logger.warn(
        { event: serverLogEvents.relayConnectionFailed.event, error },
        serverLogEvents.relayConnectionFailed.message,
      );
      socket.destroy();
    });
  });
  app.addHook('preClose', async () => relays.close());
  return app as unknown as FastifyInstance;
}
