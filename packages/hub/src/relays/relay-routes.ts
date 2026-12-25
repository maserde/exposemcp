import { publicKeySchema } from '@mcp-platform/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseBody } from '../http/problem.ts';
import type { RelayConnections } from './relay-connections.ts';
import type { RelayService } from './relay-service.ts';

const createRelaySchema = z.strictObject({
  name: z.string().regex(/^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/, 'Use 1 to 40 lowercase letters, digits or hyphens.'),
});
const createPairingSchema = z.strictObject({ token: z.string().min(1).max(200), publicKey: publicKeySchema });
const changeKeySchema = z.strictObject({ publicKey: publicKeySchema, proof: z.string().max(2000) });

interface RelayParams {
  Params: { relayId: string };
}

/** The routes that a Relay itself uses. They are reachable from the internet. */
export function registerRelayPublicRoutes(app: FastifyInstance, service: RelayService): void {
  app.post('/api/v1/pairings', async (request, reply) => {
    const { token, publicKey } = parseBody(createPairingSchema, request.body);
    return reply.code(201).send(await service.pair(token, publicKey));
  });
  app.put<RelayParams>('/api/v1/relays/:relayId/public-key', async (request, reply) => {
    const { publicKey, proof } = parseBody(changeKeySchema, request.body);
    await service.changePublicKey(request.params.relayId, publicKey, proof);
    return reply.code(204).send();
  });
}

/** The routes to manage Relays. Only the owner may reach them. */
export function registerRelayOwnerRoutes(
  app: FastifyInstance,
  service: RelayService,
  connections: RelayConnections,
): void {
  app.get('/api/v1/relays', async () => ({ items: await service.list(), nextCursor: null }));
  app.post('/api/v1/relays', async (request, reply) =>
    reply.code(201).send(await service.create(parseBody(createRelaySchema, request.body).name)),
  );
  app.delete<RelayParams>('/api/v1/relays/:relayId', async (request, reply) => {
    await service.unpair(request.params.relayId);
    return reply.code(204).send();
  });
  app.post<RelayParams>('/api/v1/relays/:relayId/pairing-tokens', async (request, reply) =>
    reply.code(201).send(await service.createPairingToken(request.params.relayId)),
  );
  app.post('/api/v1/hub-key-changes', async (_request, reply) => {
    await service.rotateHubKey();
    return reply.code(204).send();
  });
  app.get('/api/v1/mcps', async () => ({
    items: (await service.list()).flatMap(({ id }) =>
      connections.mcps(id).map(({ name, status, protocolVersion, tools }) => ({
        name,
        relayId: id,
        status,
        protocolVersion,
        tools: tools.map((tool) => tool.name),
      })),
    ),
    nextCursor: null,
  }));
}
