import { auditActors } from '@exposemcp/hub/audit/audit-constants.ts';
import type { AuditLog } from '@exposemcp/hub/audit/audit-log.ts';
import { actionSchema } from '@exposemcp/hub/http/actions.ts';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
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
import { registerMcpToolGroupRoutes } from '@exposemcp/hub/modules/mcp-tool-groups/mcp-tool-group-routes.ts';
import type { McpToolGroupService } from '@exposemcp/hub/modules/mcp-tool-groups/mcp-tool-group-service.ts';
import { registerMcpRoutes } from '@exposemcp/hub/modules/mcps/mcp-routes.ts';
import type { McpService } from '@exposemcp/hub/modules/mcps/mcp-service.ts';
import { registerRelayOwnerRoutes } from '@exposemcp/hub/modules/relays/relay-routes.ts';
import type { RelayService } from '@exposemcp/hub/modules/relays/relay-service.ts';
import { registerRoleRoutes } from '@exposemcp/hub/modules/roles/role-routes.ts';
import type { RoleService } from '@exposemcp/hub/modules/roles/role-service.ts';
import { registerUserRoutes } from '@exposemcp/hub/modules/users/user-routes.ts';
import type { UserService } from '@exposemcp/hub/modules/users/user-service.ts';
import { ownerAuditEvents } from './server-constants.ts';
import { serverErrors } from './server-errors.ts';

export interface OwnerServices {
  relayService: RelayService;
  mcpService: McpService;
  credentialService: CredentialService;
  autoApproval: AutoApproval;
  userService: UserService;
  roleService: RoleService;
  mcpToolGroupService: McpToolGroupService;
  integrationService: IntegrationService;
  addresses: PublicAddresses;
  audit: AuditLog;
  activity: ActivityStore | undefined;
}

/** Registers and checks action declarations for the management routes on either listener. */
export function registerOwnerRoutes(app: RestApp, services: OwnerServices): void {
  app.addHook('onRoute', ({ config, method, url }) => {
    const action = config?.action;
    if (action !== 'owner_only' && !actionSchema.safeParse(action).success) {
      throw serverErrors.invalidManagementAction([method].flat().join(', '), url);
    }
  });
  registerRelayOwnerRoutes(app, services.relayService);
  registerMcpRoutes(app, services.mcpService);
  registerCredentialRoutes(app, services.credentialService);
  registerAutoApprovalRoutes(app, services.autoApproval);
  registerUserRoutes(app, services.userService);
  registerRoleRoutes(app, services.roleService);
  registerMcpToolGroupRoutes(app, services.mcpToolGroupService);
  registerActivityRoutes(app, services.activity);
  registerIntegrationRoutes(app, services.integrationService);
  registerPublicAddressRoutes(app, services.addresses);
  app.get('/api/v1/openapi.json', { config: { action: 'owner_only' }, schema: { hide: true } }, async () =>
    app.swagger(),
  );

  app.addHook('onResponse', async (request, reply) => {
    const isRead = request.method === 'GET' || request.method === 'HEAD';
    if (isRead || (reply.statusCode >= 400 && !request.ownerChangeSaved) || !request.actor) {
      return;
    }
    const route = request.routeOptions.url ?? request.url;
    const [pathId] = Object.values(request.params as Record<string, string>);
    const createdId = reply.getHeader('location')?.toString().split('/').at(-1);
    const session = request.consoleSession;
    services.audit.recordChange({
      event: ownerAuditEvents.ownerChange,
      requestId: request.id,
      actor: request.actor,
      actorId: session?.listedUserId ?? session?.userId,
      actorEmail: session?.email,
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
