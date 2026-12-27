import { auditActors } from '../audit/audit-constants.ts';
import type { AuditLog } from '../audit/audit-log.ts';
import type { RestApp } from '../http/rest-app.ts';
import { registerAccessGroupRoutes } from '../modules/access-groups/access-group-routes.ts';
import type { AccessGroupService } from '../modules/access-groups/access-group-service.ts';
import { registerActivityRoutes } from '../modules/activity/activity-routes.ts';
import type { ActivityStore } from '../modules/activity/activity-store.ts';
import type { AutoApproval } from '../modules/auto-approval/auto-approval.ts';
import { registerAutoApprovalRoutes } from '../modules/auto-approval/auto-approval-routes.ts';
import { registerCredentialRoutes } from '../modules/credentials/credential-routes.ts';
import type { CredentialService } from '../modules/credentials/credential-service.ts';
import { registerPublicAddressRoutes } from '../modules/external-resources/public-address-routes.ts';
import type { PublicAddresses } from '../modules/external-resources/public-addresses.ts';
import { registerIntegrationRoutes } from '../modules/integration-settings/integration-routes.ts';
import type { IntegrationService } from '../modules/integration-settings/integration-service.ts';
import { registerMcpRoutes } from '../modules/mcps/mcp-routes.ts';
import type { McpService } from '../modules/mcps/mcp-service.ts';
import { registerRelayOwnerRoutes } from '../modules/relays/relay-routes.ts';
import type { RelayService } from '../modules/relays/relay-service.ts';
import { registerUserRoutes } from '../modules/users/user-routes.ts';
import type { UserService } from '../modules/users/user-service.ts';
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
      details: { method: request.method, route },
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
