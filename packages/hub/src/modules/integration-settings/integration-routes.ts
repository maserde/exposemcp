import { requireFreshLogin } from '@exposemcp/hub/http/console-session.ts';
import { markOwnerChangeSaved, type RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, noContent, pageQuery } from '@exposemcp/hub/http/schemas.ts';
import { type IntegrationName, integrationNames, integrationSchemas } from '@exposemcp/hub/settings/integrations.ts';
import { integrationSchema } from './integration-schemas.ts';
import type { IntegrationService } from './integration-service.ts';

/** Registers the integration list and routes for each supported integration. */
export function registerIntegrationRoutes(app: RestApp, service: IntegrationService): void {
  app.get(
    '/api/v1/integrations',
    {
      config: { action: 'integrations.read' },
      schema: { tags: ['integrations'], querystring: pageQuery, response: { 200: listOf(integrationSchema) } },
    },
    async () => ({ items: await service.list(), nextCursor: null }),
  );
  for (const name of integrationNames) {
    registerIntegration(app, service, name);
  }
}

/** Registers integration settings routes, with changes and removal restricted to a recent owner session. */
function registerIntegration(app: RestApp, service: IntegrationService, name: IntegrationName): void {
  const path = `/api/v1/integrations/${name}`;
  const tags = ['integrations'];
  app.get(
    path,
    { config: { action: 'integrations.read' }, schema: { tags, response: { 200: integrationSchema } } },
    async () => service.get(name),
  );
  app.put(
    path,
    {
      config: { action: 'owner_only' },
      preHandler: requireFreshLogin,
      schema: { tags, body: integrationSchemas[name], response: { 200: integrationSchema } },
    },
    async (request) => service.save(name, request.body, markOwnerChangeSaved(request)),
  );
  app.delete(
    path,
    { config: { action: 'owner_only' }, preHandler: requireFreshLogin, schema: { tags, response: { 204: noContent } } },
    async (request, reply) => {
      await service.delete(name, markOwnerChangeSaved(request));
      return reply.code(204).send(null);
    },
  );
}
