import { z } from 'zod';
import { requireFreshLogin } from '../../http/console-session.ts';
import { markOwnerChangeSaved, type RestApp } from '../../http/rest-app.ts';
import { listOf, noContent, pageQuery } from '../../http/schemas.ts';
import { type IntegrationName, integrationNames, integrationSchemas } from '../../settings/integrations.ts';
import type { IntegrationService } from './integration-service.ts';

const integrationSchema = z.object({
  name: z.enum(integrationNames),
  configured: z.boolean(),
  settings: z.record(z.string(), z.string().nullable()).nullable(),
});

export type IntegrationResponse = z.infer<typeof integrationSchema>;

/** Registers the owner integration list and routes for each supported integration. */
export function registerIntegrationRoutes(app: RestApp, service: IntegrationService): void {
  app.get(
    '/api/v1/integrations',
    { schema: { tags: ['integrations'], querystring: pageQuery, response: { 200: listOf(integrationSchema) } } },
    async () => ({ items: await service.list(), nextCursor: null }),
  );
  for (const name of integrationNames) {
    registerIntegration(app, service, name);
  }
}

/** Registers an integration's settings routes, requiring a fresh login for changes and removal. */
function registerIntegration(app: RestApp, service: IntegrationService, name: IntegrationName): void {
  const path = `/api/v1/integrations/${name}`;
  const tags = ['integrations'];
  app.get(path, { schema: { tags, response: { 200: integrationSchema } } }, async () => service.get(name));
  app.put(
    path,
    {
      preHandler: requireFreshLogin,
      schema: { tags, body: integrationSchemas[name], response: { 200: integrationSchema } },
    },
    async (request) => service.save(name, request.body, markOwnerChangeSaved(request)),
  );
  app.delete(
    path,
    { preHandler: requireFreshLogin, schema: { tags, response: { 204: noContent } } },
    async (request, reply) => {
      await service.delete(name, markOwnerChangeSaved(request));
      return reply.code(204).send(null);
    },
  );
}
