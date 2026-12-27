import { z } from 'zod';
import type { RestApp } from '../http/rest-app.ts';
import { listOf, noContent, pageQuery, timestamp, toPage } from '../http/schemas.ts';
import { accessGroupIds, accessInput, accessSchema } from '../modules/access-grants/access-grants-schemas.ts';
import {
  API_KEYS_PATH,
  CLIENTS_PATH,
  MAX_CREDENTIAL_NAME_CHARS,
} from '../modules/credentials/credentials-constants.ts';
import type { CredentialType } from './credential-repository.ts';
import type { CreatedCredential, CredentialService } from './credential-service.ts';

const status = z.enum(['pending', 'active', 'revoked']);
const name = z.string().trim().min(1).max(MAX_CREDENTIAL_NAME_CHARS);

const credentialSchema = z.object({
  id: z.string(),
  type: z.enum(['api_key', 'oauth_grant']),
  name: z.string(),
  status,
  keyHint: z.string().nullable(),
  expiresAt: timestamp.nullable(),
  userId: z.string().nullable(),
  userEmail: z.string().nullable(),
  clientId: z.string().nullable(),
  redirectUris: z.array(z.string()),
  requestedMcpId: z.string().nullable(),
  rememberApp: z.boolean(),
  access: accessSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
  lastUsedAt: timestamp.nullable(),
});

const apiKeySchema = credentialSchema.extend({ accessGroupIds });

export type ApiKeyResponse = z.infer<typeof apiKeySchema>;

export type CreatedApiKeyResponse = ApiKeyResponse & Pick<CreatedCredential, 'key'>;

export const clientSchema = credentialSchema.extend({
  listedUserId: z.string().nullable(),
  disconnectedAt: timestamp.nullable(),
});

export type ClientResponse = z.infer<typeof clientSchema>;

const patch = z.strictObject({
  name: name.optional(),
  status: z.enum(['active', 'revoked']).optional(),
  rememberApp: z
    .boolean()
    .optional()
    .describe('Only for client apps. New registrations of the same app get this access.'),
  access: accessInput.optional(),
});

const params = z.object({ credentialId: z.string() });

/** Registers API key and client routes, keeping the legacy OAuth grants path compatible. */
export function registerCredentialRoutes(app: RestApp, service: CredentialService): void {
  app.post(
    API_KEYS_PATH,
    {
      schema: {
        tags: ['api-keys'],
        body: z.strictObject({
          name,
          expiresAt: timestamp,
          access: accessInput.optional(),
          accessGroupIds: accessGroupIds.optional(),
        }),
        response: { 201: apiKeySchema.extend({ key: z.string().describe('Shown only once.') }) },
      },
    },
    async ({ body }, reply) => {
      const apiKey = await service.createApiKey(body);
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
  app.get(
    path,
    {
      schema: {
        tags,
        querystring: pageQuery.extend({ status: status.optional() }),
        response: { 200: listOf(schema) },
      },
    },
    async ({ query }) => {
      const credentials = await service.list(type);
      return toPage(query.status ? credentials.filter((item) => item.status === query.status) : credentials, query);
    },
  );
  app.get(`${path}/:credentialId`, { schema: { tags, params, response: { 200: schema } } }, async (request) =>
    service.get(type, request.params.credentialId),
  );
  app.patch(
    `${path}/:credentialId`,
    {
      schema: {
        tags,
        params,
        body:
          type === 'api_key'
            ? patch.extend({
                accessGroupIds: accessGroupIds.optional(),
                expectedAccessGroupIds: accessGroupIds.optional(),
              })
            : patch,
        response: { 200: schema },
      },
    },
    async (request) => service.update(type, request.params.credentialId, request.body),
  );
  app.delete(
    `${path}/:credentialId`,
    { schema: { tags, params, response: { 204: noContent } } },
    async (request, reply) => {
      await service.delete(type, request.params.credentialId);
      return reply.code(204).send(null);
    },
  );
}
