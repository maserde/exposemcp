import { timestamp } from '@exposemcp/hub/http/schemas.ts';
import { accessSchema, mcpToolGroupIds } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import { z } from 'zod';
import type { CreatedCredential } from './credential-service.ts';

export const credentialStatusSchema = z
  .enum(['pending', 'active', 'revoked'])
  .describe('A client is never pending any more: it is active at once, or revoked (blocked). Kept for API v1.');

const credentialSchema = z.object({
  id: z.string(),
  type: z.enum(['api_key', 'oauth_grant']),
  name: z.string(),
  status: credentialStatusSchema,
  keyHint: z.string().nullable(),
  expiresAt: timestamp.nullable(),
  userId: z.string().nullable(),
  userEmail: z.string().nullable(),
  clientId: z.string().nullable(),
  redirectUris: z.array(z.string()),
  requestedMcpId: z.string().nullable(),
  rememberApp: z.boolean().describe('Derived from redirect addresses. A PATCH cannot change this value.'),
  access: accessSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
  lastUsedAt: timestamp.nullable(),
});

export const apiKeySchema = credentialSchema.extend({ mcpToolGroupIds });

export type ApiKeyResponse = z.infer<typeof apiKeySchema>;

export type CreatedApiKeyResponse = ApiKeyResponse & Pick<CreatedCredential, 'key'>;

export const clientSchema = credentialSchema.extend({
  listedUserId: z.string().nullable(),
  disconnectedAt: timestamp.nullable(),
});

export type ClientResponse = z.infer<typeof clientSchema>;
