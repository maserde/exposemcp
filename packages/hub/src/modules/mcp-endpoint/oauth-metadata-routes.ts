import { MCP_PATH, mcpResourceUrl } from '@exposemcp/hub/modules/external-resources/mcp-address.ts';
import { AUTHORIZATION_SERVER_METADATA_PATH, OAUTH_SCOPES } from '@exposemcp/hub/modules/oauth/oauth-constants.ts';
import { serveOAuth } from '@exposemcp/hub/modules/oauth/oauth-routes.ts';
import type { OAuthService } from '@exposemcp/hub/modules/oauth/oauth-service.ts';
import type { FastifyInstance } from 'fastify';
import type { McpAuthorizer } from './mcp-authorizer.ts';
import { RESOURCE_METADATA_PATH } from './mcp-endpoint-constants.ts';

/** The public documents that tell an MCP client how to log in. */
export function registerOAuthMetadataRoutes(
  app: FastifyInstance,
  authorizer: McpAuthorizer,
  oauth: OAuthService,
): void {
  for (const url of [RESOURCE_METADATA_PATH, `${RESOURCE_METADATA_PATH}${MCP_PATH}`]) {
    app.get(url, { schema: { hide: true } }, async (request) => ({
      resource: mcpResourceUrl((await authorizer.findMcp(request)).hostname!),
      authorization_servers: [(await oauth.current()).provider.issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: OAUTH_SCOPES,
    }));
  }
  // Older clients do not know the document above, and look for the login service at the address of the MCP.
  app.get(`${AUTHORIZATION_SERVER_METADATA_PATH}${MCP_PATH}`, { schema: { hide: true } }, async (request, reply) => {
    await authorizer.findMcp(request);
    request.raw.url = AUTHORIZATION_SERVER_METADATA_PATH;

    return serveOAuth(oauth, request, reply);
  });
}
