import type { FastifyInstance } from 'fastify';
import type { WorkOsConnection } from '../workos/workos-connection.ts';
import { OAUTH_SCOPES, RESOURCE_METADATA_PATH } from './access-constants.ts';
import { type McpAuthorizer, resourceUrl } from './mcp-authorizer.ts';

/** The public documents that tell an MCP client how to log in. */
export function registerOAuthMetadataRoutes(
  app: FastifyInstance,
  authorizer: McpAuthorizer,
  workos: WorkOsConnection,
): void {
  for (const url of [RESOURCE_METADATA_PATH, `${RESOURCE_METADATA_PATH}/mcp`]) {
    app.get(url, { schema: { hide: true } }, async (request) => ({
      resource: resourceUrl(await authorizer.findMcp(request)),
      authorization_servers: [await workos.authkitUrl()],
      bearer_methods_supported: ['header'],
      scopes_supported: OAUTH_SCOPES,
    }));
  }
  // Older clients do not know the document above, and look for the login service at the address of the MCP.
  for (const url of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp']) {
    app.get(url, { schema: { hide: true } }, async (request) => {
      await authorizer.findMcp(request);
      return workos.authorizationServerMetadata();
    });
  }
}
