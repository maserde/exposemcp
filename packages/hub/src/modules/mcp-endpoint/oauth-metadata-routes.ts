import type { WorkOsConnection } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import { MCP_PATH, mcpResourceUrl } from '@exposemcp/hub/modules/external-resources/mcp-address.ts';
import type { FastifyInstance } from 'fastify';
import type { McpAuthorizer } from './mcp-authorizer.ts';
import { OAUTH_SCOPES, RESOURCE_METADATA_PATH } from './mcp-endpoint-constants.ts';

/** The public documents that tell an MCP client how to log in. */
export function registerOAuthMetadataRoutes(
  app: FastifyInstance,
  authorizer: McpAuthorizer,
  workos: WorkOsConnection,
): void {
  for (const url of [RESOURCE_METADATA_PATH, `${RESOURCE_METADATA_PATH}${MCP_PATH}`]) {
    app.get(url, { schema: { hide: true } }, async (request) => ({
      resource: mcpResourceUrl((await authorizer.findMcp(request)).hostname!),
      authorization_servers: [await workos.authkitUrl()],
      bearer_methods_supported: ['header'],
      scopes_supported: OAUTH_SCOPES,
    }));
  }
  // Older clients do not know the document above, and look for the login service at the address of the MCP.
  for (const url of ['/.well-known/oauth-authorization-server', `/.well-known/oauth-authorization-server${MCP_PATH}`]) {
    app.get(url, { schema: { hide: true } }, async (request) => {
      await authorizer.findMcp(request);
      return workos.authorizationServerMetadata();
    });
  }
}
