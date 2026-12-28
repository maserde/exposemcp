import { auditActors } from '@exposemcp/hub/audit/audit-constants.ts';
import type { AuditLog } from '@exposemcp/hub/audit/audit-log.ts';
import { markOwnerChangeSaved, type RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, noContent, pageQuery, resourceName, timestamp, toPage } from '@exposemcp/hub/http/schemas.ts';
import {
  RELAY_PAIRING_PATH,
  relayKeyChangeRequestSchema,
  relayPairingRequestSchema,
  relayPairingResponseSchema,
  relayPublicKeyPath,
} from '@exposemcp/shared';
import { z } from 'zod';
import { relaySchema } from './relay-schemas.ts';
import type { RelayService } from './relay-service.ts';
import { relaysLogEvents } from './relays-constants.ts';

const relayParams = z.object({ relayId: z.string() });

/** The routes that a Relay itself uses. They are reachable from the internet. */
export function registerRelayPublicRoutes(
  app: RestApp,
  service: RelayService,
  audit: Pick<AuditLog, 'recordChange'>,
): void {
  app.post(
    RELAY_PAIRING_PATH,
    {
      schema: {
        tags: ['relays'],
        body: relayPairingRequestSchema,
        response: { 201: relayPairingResponseSchema },
      },
    },
    async ({ body }, reply) => reply.code(201).send(await service.pair(body.token, body.publicKey)),
  );
  app.put(
    relayPublicKeyPath(':relayId'),
    {
      schema: {
        tags: ['relays'],
        params: relayParams,
        body: relayKeyChangeRequestSchema,
        response: { 204: noContent },
      },
    },
    async ({ params, body, id }, reply) => {
      await service.changePublicKey(params.relayId, body.publicKey, body.proof, (): void => {
        audit.recordChange({
          event: relaysLogEvents.relayKeyChanged.event,
          actor: auditActors.relay,
          requestId: id,
          resourceId: params.relayId,
        });
      });
      return reply.code(204).send(null);
    },
  );
}

/** Registers Relay management routes and the owner-only Hub key change. */
export function registerRelayOwnerRoutes(app: RestApp, service: RelayService): void {
  app.get(
    '/api/v1/relays',
    {
      config: { action: 'relays.read' },
      schema: { tags: ['relays'], querystring: pageQuery, response: { 200: listOf(relaySchema) } },
    },
    async ({ query }) => toPage(await service.list(), query),
  );
  app.post(
    '/api/v1/relays',
    {
      config: { action: 'relays.manage' },
      schema: { tags: ['relays'], body: z.strictObject({ name: resourceName }), response: { 201: relaySchema } },
    },
    async ({ body }, reply) => {
      const relay = await service.create(body.name);
      return reply.code(201).header('location', `/api/v1/relays/${relay.id}`).send(relay);
    },
  );
  app.get(
    '/api/v1/relays/:relayId',
    {
      config: { action: 'relays.read' },
      schema: { tags: ['relays'], params: relayParams, response: { 200: relaySchema } },
    },
    async ({ params }) => service.get(params.relayId),
  );
  app.delete(
    '/api/v1/relays/:relayId',
    {
      config: { action: 'relays.manage' },
      schema: { tags: ['relays'], params: relayParams, response: { 204: noContent } },
    },
    async (request, reply) => {
      await service.unpair(request.params.relayId, markOwnerChangeSaved(request));
      return reply.code(204).send(null);
    },
  );
  app.post(
    '/api/v1/relays/:relayId/pairing-tokens',
    {
      config: { action: 'relays.manage' },
      schema: {
        tags: ['relays'],
        params: relayParams,
        response: { 201: z.object({ token: z.string(), relayId: z.string(), expiresAt: timestamp }) },
      },
    },
    async ({ params }, reply) => reply.code(201).send(await service.createPairingToken(params.relayId)),
  );
  app.post(
    '/api/v1/hub-key-changes',
    { config: { action: 'owner_only' }, schema: { tags: ['relays'], response: { 204: noContent } } },
    async (_request, reply) => {
      await service.rotateHubKey();
      return reply.code(204).send(null);
    },
  );
}
