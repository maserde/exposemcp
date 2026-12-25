import { randomUUID } from 'node:crypto';
import type { Socket } from 'node:net';
import { MAX_MESSAGE_BYTES } from '@mcp-platform/shared';
import fastify, { type FastifyInstance, LogController } from 'fastify';
import type { Logger } from 'pino';
import { WebSocketServer } from 'ws';
import { type McpEndpointOptions, registerMcpEndpoint } from '../mcp-endpoint/mcp-endpoint.ts';
import { registerRelayPublicRoutes } from '../relays/relay-routes.ts';
import type { RelayService } from '../relays/relay-service.ts';
import { HttpProblem, sendProblem } from './problem.ts';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
export const RELAY_CONNECTION_PATH = '/api/v1/relay-connection';

export function createHttpServer(logger: Logger): FastifyInstance {
  const app = fastify({
    loggerInstance: logger,
    genReqId: () => randomUUID(),
    logController: new LogController({ disableRequestLogging: true, requestIdLogLabel: 'requestId' }),
    bodyLimit: MAX_BODY_BYTES,
  });
  app.setErrorHandler(sendProblem);
  app.setNotFoundHandler((request, reply) =>
    sendProblem(new HttpProblem(404, 'not_found', 'This address does not exist.'), request, reply),
  );
  return app as unknown as FastifyInstance;
}

export interface PublicServerOptions extends McpEndpointOptions {
  relayService: RelayService;
}

/** The part of the Hub that is reachable from the internet. */
export function createPublicServer({ relays, relayService, logger, ...options }: PublicServerOptions): FastifyInstance {
  const app = createHttpServer(logger);
  app.get('/health', async () => ({ status: 'ok' }));
  registerRelayPublicRoutes(app, relayService);
  registerMcpEndpoint(app, { relays, logger, ...options });

  const webSockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  app.server.on('upgrade', (request, socket, head) => {
    if (request.url !== RELAY_CONNECTION_PATH) {
      return void socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    }
    webSockets.handleUpgrade(request, socket as Socket, head, (webSocket) => void relays.accept(webSocket));
  });
  app.addHook('preClose', async () => relays.close());
  return app;
}
