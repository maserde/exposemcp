import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, noContent, pageQuery, problemSchema, toPage } from '@exposemcp/hub/http/schemas.ts';
import type { SignedInUser } from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import { clientSchema } from '@exposemcp/hub/modules/credentials/credential-schemas.ts';
import { mcpSchema, toolSchema } from '@exposemcp/hub/modules/mcps/mcp-schemas.ts';
import { userSchema } from '@exposemcp/hub/modules/users/user-schemas.ts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ME_PATH } from './me-constants.ts';
import type { MeService } from './me-service.ts';

const tags = ['me'];
const profile = userSchema.pick({ id: true, email: true, name: true, pictureUrl: true, createdAt: true });
const mcp = mcpSchema.pick({ id: true, name: true, url: true, status: true }).extend({
  tools: z.array(toolSchema.pick({ id: true, name: true })),
});
const client = clientSchema.pick({ id: true, name: true, status: true, lastUsedAt: true, createdAt: true });

/** Gets both account identifiers from the session set by the listed-user hook. */
function signedInUser({ consoleSession }: FastifyRequest): SignedInUser {
  return { listedUserId: consoleSession!.listedUserId!, userId: consoleSession!.userId };
}

/** Registers the own-resource routes inside the listed-user scope. */
export function registerMeRoutes(app: RestApp, me: MeService): void {
  app.get(ME_PATH, { schema: { tags, response: { 200: profile } } }, async (request) =>
    me.profile(signedInUser(request)),
  );
  app.get(
    `${ME_PATH}/mcps`,
    { schema: { tags, querystring: pageQuery, response: { 200: listOf(mcp) } } },
    async (request) => toPage(await me.mcps(signedInUser(request)), request.query),
  );
  app.get(
    `${ME_PATH}/clients`,
    { schema: { tags, querystring: pageQuery, response: { 200: listOf(client) } } },
    async (request) => toPage(await me.clients(signedInUser(request)), request.query),
  );
  app.delete(
    `${ME_PATH}/clients/:clientId`,
    {
      schema: {
        tags,
        params: z.object({ clientId: z.string() }),
        response: { 204: noContent, 404: problemSchema, 409: problemSchema, 503: problemSchema },
      },
    },
    async (request, reply) => {
      await me.disconnect(signedInUser(request), request.params.clientId, request.id);
      return reply.code(204).send(null);
    },
  );
}
