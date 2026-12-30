import { managementActor } from '@exposemcp/hub/http/management-actor.ts';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, noContent, pageQuery, timestamp, toPage } from '@exposemcp/hub/http/schemas.ts';
import { accessInput, mcpToolGroupIds } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import { z } from 'zod';
import type { CredentialType } from './credential-repository.ts';
import { apiKeySchema, clientSchema, credentialStatusSchema } from './credential-schemas.ts';
import type { CredentialService } from './credential-service.ts';
import { API_KEYS_PATH, CLIENTS_PATH, MAX_CREDENTIAL_NAME_CHARS } from './credentials-constants.ts';

const name = z.string().trim().min(1).max(MAX_CREDENTIAL_NAME_CHARS);

const patch = z.strictObject({
  name: name.optional(),
  status: z.enum(['active', 'revoked']).optional(),
  rememberApp: z
    .boolean()
    .optional()
    .describe(
      'Accepted for v1 compatibility only. This changes nothing. True requires public HTTPS redirect addresses.',
    ),
  access: accessInput.optional(),
});

const params = z.object({ credentialId: z.string() });

/** Registers API key and client routes, keeping the legacy OAuth grants path compatible. */
export function registerCredentialRoutes(app: RestApp, service: CredentialService): void {
  app.post(
    API_KEYS_PATH,
    {
      config: { action: 'api_keys.manage' },
      schema: {
        tags: ['api-keys'],
        body: z.strictObject({
          name,
          expiresAt: timestamp,
          access: accessInput.optional(),
          mcpToolGroupIds: mcpToolGroupIds.optional(),
        }),
        response: { 201: apiKeySchema.extend({ key: z.string().describe('Shown only once.') }) },
      },
    },
    async (request, reply) => {
      const apiKey = await service.createApiKey(request.body, managementActor(request));
      return reply.code(201).header('location', `${API_KEYS_PATH}/${apiKey.id}`).send(apiKey);
    },
  );
  registerCommonRoutes(app, service, API_KEYS_PATH, 'api_key');
  registerCommonRoutes(app, service, CLIENTS_PATH, 'oauth_grant');
  // The address of the clients until version 0.1.1. It stays, because v1 of the API must not break (BE-30, BE-61).
  registerCommonRoutes(app, service, '/api/v1/oauth-grants', 'oauth_grant');
}

/** Both kinds of credentials are read, changed and removed in the same way. */
function registerCommonRoutes(app: RestApp, service: CredentialService, path: string, type: CredentialType): void {
  const tags = [path.split('/').at(-1)!];
  const schema = type === 'api_key' ? apiKeySchema : clientSchema;
  const read = type === 'api_key' ? 'api_keys.read' : 'clients.read';
  const manage = type === 'api_key' ? 'api_keys.manage' : 'clients.manage';
  app.get(
    path,
    {
      config: { action: read },
      schema: {
        tags,
        querystring: pageQuery.extend({ status: credentialStatusSchema.optional() }),
        response: { 200: listOf(schema) },
      },
    },
    async ({ query }) => {
      const credentials = await service.list(type);
      return toPage(query.status ? credentials.filter((item) => item.status === query.status) : credentials, query);
    },
  );
  app.get(
    `${path}/:credentialId`,
    { config: { action: read }, schema: { tags, params, response: { 200: schema } } },
    async (request) => service.get(type, request.params.credentialId),
  );
  app.patch(
    `${path}/:credentialId`,
    {
      config: { action: manage },
      schema: {
        tags,
        params,
        body:
          type === 'api_key'
            ? patch.extend({
                mcpToolGroupIds: mcpToolGroupIds.optional(),
                expectedMcpToolGroupIds: mcpToolGroupIds.optional(),
              })
            : patch,
        response: { 200: schema },
      },
    },
    async (request) => service.update(type, request.params.credentialId, request.body, managementActor(request)),
  );
  app.delete(
    `${path}/:credentialId`,
    { config: { action: manage }, schema: { tags, params, response: { 204: noContent } } },
    async (request, reply) => {
      await service.delete(type, request.params.credentialId, managementActor(request));
      return reply.code(204).send(null);
    },
  );
}
