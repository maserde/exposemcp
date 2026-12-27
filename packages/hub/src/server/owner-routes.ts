import { auditActors } from '@exposemcp/hub/audit/audit-constants.ts';
import type { AuditLog } from '@exposemcp/hub/audit/audit-log.ts';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { registerAccessGroupRoutes } from '@exposemcp/hub/modules/access-groups/access-group-routes.ts';
import type { AccessGroupService } from '@exposemcp/hub/modules/access-groups/access-group-service.ts';
import { registerActivityRoutes } from '@exposemcp/hub/modules/activity/activity-routes.ts';
import type { ActivityStore } from '@exposemcp/hub/modules/activity/activity-store.ts';
import type { AutoApproval } from '@exposemcp/hub/modules/auto-approval/auto-approval.ts';
import { registerAutoApprovalRoutes } from '@exposemcp/hub/modules/auto-approval/auto-approval-routes.ts';
import { registerCredentialRoutes } from '@exposemcp/hub/modules/credentials/credential-routes.ts';
import type { CredentialService } from '@exposemcp/hub/modules/credentials/credential-service.ts';
import { registerPublicAddressRoutes } from '@exposemcp/hub/modules/external-resources/public-address-routes.ts';
import type { PublicAddresses } from '@exposemcp/hub/modules/external-resources/public-addresses.ts';
import { registerIntegrationRoutes } from '@exposemcp/hub/modules/integration-settings/integration-routes.ts';
import type { IntegrationService } from '@exposemcp/hub/modules/integration-settings/integration-service.ts';
import { registerMcpRoutes } from '@exposemcp/hub/modules/mcps/mcp-routes.ts';
import type { McpService } from '@exposemcp/hub/modules/mcps/mcp-service.ts';
import { registerRelayOwnerRoutes } from '@exposemcp/hub/modules/relays/relay-routes.ts';
import type { RelayService } from '@exposemcp/hub/modules/relays/relay-service.ts';
import { registerUserRoutes } from '@exposemcp/hub/modules/users/user-routes.ts';
import type { UserService } from '@exposemcp/hub/modules/users/user-service.ts';
import { ownerAuditEvents } from './server-constants.ts';

export interface OwnerServices {
  relayService: RelayService;
  mcpService: McpService;
  credentialService: CredentialService;
  autoApproval: AutoApproval;
  userService: UserService;
  accessGroupService: AccessGroupService;
  integrationService: IntegrationService;
  addresses: PublicAddresses;
  audit: AuditLog;
  activity: ActivityStore | undefined;
}

/** All routes to manage the Hub. The caller must make sure that only the owner reaches them. */
export function registerOwnerRoutes(app: RestApp, services: OwnerServices): void {
  registerRelayOwnerRoutes(app, services.relayService);
  registerMcpRoutes(app, services.mcpService);
  registerCredentialRoutes(app, services.credentialService);
  registerAutoApprovalRoutes(app, services.autoApproval);
  registerUserRoutes(app, services.userService);
  registerAccessGroupRoutes(app, services.accessGroupService);
  registerActivityRoutes(app, services.activity);
  registerIntegrationRoutes(app, services.integrationService);
  registerPublicAddressRoutes(app, services.addresses);
  app.get('/api/v1/openapi.json', { schema: { hide: true } }, async () => app.swagger());

  app.addHook('onResponse', async (request, reply) => {
    if (request.method === 'GET' || (reply.statusCode >= 400 && !request.ownerChangeSaved) || !request.actor) {
      return;
    }
    const route = request.routeOptions.url ?? request.url;
    const [pathId] = Object.values(request.params as Record<string, string>);
    const createdId = reply.getHeader('location')?.toString().split('/').at(-1);
    services.audit.recordChange({
      event: ownerAuditEvents.ownerChange,
      requestId: request.id,
      actor: request.actor,
      resourceId: pathId ?? createdId ?? route.split('/').at(-1)!,
      details: { method: request.method, route, ...request.ownerChangeDetails },
    });
  });
}

/** The server on the local socket. Whoever can open the socket already controls the Hub (BE-16, BE-43). */
export function registerLocalOwnerServer(app: RestApp, services: OwnerServices): void {
  app.addHook('onRequest', async (request) => {
    request.actor = auditActors.localCli;
  });
  // As a plugin, the routes load after the OpenAPI plugin, which must see them.
  app.register(async (owner) => registerOwnerRoutes(owner, services));
}
