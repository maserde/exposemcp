import { rm } from 'node:fs/promises';
import { AuditLog } from '@exposemcp/hub/audit/audit-log.ts';
import { backUpDaily, migrateHubDatabase, scheduleDailyBackups } from '@exposemcp/hub/db/backup-database.ts';
import { createRestApp } from '@exposemcp/hub/http/rest-app.ts';
import type { HubIdentity } from '@exposemcp/hub/identity/hub-identity-store.ts';
import { HubIdentityStore } from '@exposemcp/hub/identity/hub-identity-store.ts';
import { identityErrors } from '@exposemcp/hub/identity/identity-errors.ts';
import { ActiveLoginProvider } from '@exposemcp/hub/integrations/active-login-provider.ts';
import { LogDelivery } from '@exposemcp/hub/integrations/loki/log-delivery.ts';
import { type WorkOsApi, WorkOsConnection } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import { openActivity } from '@exposemcp/hub/modules/activity/activity-store.ts';
import { ClientAdmission } from '@exposemcp/hub/modules/auto-approval/client-admission.ts';
import { CredentialRepository } from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import { CredentialService } from '@exposemcp/hub/modules/credentials/credential-service.ts';
import { ExternalResourceRepository } from '@exposemcp/hub/modules/external-resources/external-resource-repository.ts';
import { PublicAddresses } from '@exposemcp/hub/modules/external-resources/public-addresses.ts';
import { IntegrationService } from '@exposemcp/hub/modules/integration-settings/integration-service.ts';
import { ConsoleLogin } from '@exposemcp/hub/modules/login/console-login.ts';
import { ConsoleSessionRepository } from '@exposemcp/hub/modules/login/console-session-repository.ts';
import { McpAuthorizer } from '@exposemcp/hub/modules/mcp-endpoint/mcp-authorizer.ts';
import { McpToolGroupRepository } from '@exposemcp/hub/modules/mcp-tool-groups/mcp-tool-group-repository.ts';
import { McpToolGroupService } from '@exposemcp/hub/modules/mcp-tool-groups/mcp-tool-group-service.ts';
import { McpRepository } from '@exposemcp/hub/modules/mcps/mcp-repository.ts';
import { McpService } from '@exposemcp/hub/modules/mcps/mcp-service.ts';
import { MeService } from '@exposemcp/hub/modules/me/me-service.ts';
import { OAuthRepository } from '@exposemcp/hub/modules/oauth/oauth-repository.ts';
import { OAuthService } from '@exposemcp/hub/modules/oauth/oauth-service.ts';
import { PairingTokenRepository } from '@exposemcp/hub/modules/relays/pairing-token-repository.ts';
import { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import { RelayRepository } from '@exposemcp/hub/modules/relays/relay-repository.ts';
import { RelayService } from '@exposemcp/hub/modules/relays/relay-service.ts';
import { RoleService } from '@exposemcp/hub/modules/roles/role-service.ts';
import { UserRepository } from '@exposemcp/hub/modules/users/user-repository.ts';
import { UserService } from '@exposemcp/hub/modules/users/user-service.ts';
import { registerLocalOwnerServer } from '@exposemcp/hub/server/owner-routes.ts';
import { createPublicServer, type PublicServerOptions } from '@exposemcp/hub/server/public-server.ts';
import { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { loadEncryption } from '@exposemcp/hub/settings/load-encryption.ts';
import { McpHostnames } from '@exposemcp/hub/settings/mcp-hostnames.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import type { LogType, McpSummary, PublicKey } from '@exposemcp/shared';
import { appendLogLine, startLogCleanup } from '@exposemcp/shared';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import {
  APP_LOG_DAYS,
  type AuditRetention,
  DEFAULT_ACTIVITY_DAYS,
  DEFAULT_RETENTION,
  LOG_RETENTION_WITH_LOKI_DAYS,
} from './hub-constants.ts';
import { hubErrors } from './hub-errors.ts';
import type { HubPaths } from './paths.ts';

export interface HubOptions {
  paths: HubPaths;
  logger: Logger;
  retention?: AuditRetention;
  activityDays?: number;
  /** Another address of the WorkOS API. Only used in tests. */
  workosApi?: WorkOsApi;
  /** Another address of the Cloudflare API. Only used in tests. */
  cloudflareUrl?: string;
  /** Observes routes before the public server starts, for coverage checks in tests. */
  onPublicRoute?: PublicServerOptions['onPublicRoute'];
  consolePage?: PublicServerOptions['consolePage'];
}

export interface Hub {
  /** Lets local callers verify Hub tokens and manage client grants without an HTTP round trip. */
  oauth: OAuthService;
  publicServer: FastifyInstance;
  /** Listens only on a local socket. Whoever can reach it already controls the Hub (BE-16). */
  ownerServer: FastifyInstance;
  /** Shuts down Hub services, waits for background work, and removes the owner socket. */
  close: () => Promise<void>;
}

/** Initializes Hub services, maintenance jobs, and HTTP handlers without starting the HTTP listeners. */
export async function createHub(options: HubOptions): Promise<Hub> {
  const { paths, logger, retention = DEFAULT_RETENTION, workosApi, cloudflareUrl } = options;
  const activityDays = options.activityDays ?? DEFAULT_ACTIVITY_DAYS;
  if (!Number.isSafeInteger(activityDays) || activityDays < 1) {
    throw hubErrors.invalidActivityDays();
  }

  const db = await migrateHubDatabase(paths, logger);
  const relays = new RelayRepository(db);
  const mcps = new McpRepository(db);
  const credentials = new CredentialRepository(db);
  const settings = new SettingsRepository(db);

  const identity = await loadIdentity(paths, relays);
  const encryption = await loadEncryption(paths.encryptionKey, settings);
  const integrations = new Integrations(settings, encryption);
  const hubSettings = new HubSettingsStore(settings, encryption);

  const workos = new WorkOsConnection(integrations, logger, workosApi);
  const loginProvider = new ActiveLoginProvider({ integrations, hubSettings, workos, logger });

  const audit = new AuditLog({
    dir: paths.logs,
    logger,
    append: appendLogLine,
    encrypt: (text: string): Promise<string> => encryption.encrypt(text),
  });

  const connections = new RelayConnections({
    identity: (): HubIdentity => identity.current,
    findPublicKey: async (relayId: string): Promise<PublicKey | null> =>
      (await relays.findById(relayId))?.publicKey ?? null,
    onMcps: (relayId: string, summaries: McpSummary[]): void => mcpService.saveReported(relayId, summaries),
    logger,
  });

  const addresses = new PublicAddresses({
    saved: new ExternalResourceRepository(db),
    settings,
    hubSettings,
    integrations,
    mcps,
    groups: new McpToolGroupRepository(db),
    workos,
    loginProvider,
    tunnelTokenFile: paths.tunnelToken,
    logger,
    cloudflareUrl,
  });

  const hostnames = new McpHostnames(settings, hubSettings);
  const mcpService = new McpService({ mcps, relays, connections, hostnames, addresses, logger });

  const logDelivery = new LogDelivery({
    dir: paths.logs,
    checkpointFile: paths.lokiCheckpoint,
    integrations,
    encryption,
  });

  const users = new UserRepository(db);
  const roleService = new RoleService(db, logger);
  const admission = new ClientAdmission({ users, mcps, credentials, audit, logger });

  const activity = openActivity(paths.activity, logger);
  const services = {
    activity,
    relayService: new RelayService({
      relays,
      pairingTokens: new PairingTokenRepository(db),
      connections,
      identity,
      addresses,
      logger,
    }),
    mcpService,
    credentialService: new CredentialService({ credentials, db, logger, hubSettings }),
    roleService,
    userService: new UserService({ users, db, hubSettings, loginProvider, logger, roles: roleService }),
    mcpToolGroupService: new McpToolGroupService(db, logger, hostnames, addresses),
    integrationService: new IntegrationService({ integrations, loginProvider, addresses, logDelivery, logger }),
    addresses,
    audit,
  };

  const oauth = new OAuthService({
    admission,
    records: new OAuthRepository(db, encryption),
    login: loginProvider,
    mcps,
    settings,
    hubSettings,
    encryption,
    logger,
  });

  const sessions = new ConsoleSessionRepository(db, encryption);

  const publicServer = createPublicServer({
    oauth,
    me: new MeService({ users, credentials, mcps: mcpService, oauth, audit, logger }),
    ...services,
    relays: connections,
    authorizer: new McpAuthorizer({ mcps, credentials, oauth, admission, users, hubSettings, logger }),
    sessions,
    login: new ConsoleLogin({ hubSettings, encryption, provider: loginProvider, logger, users, sessions }),
    onPublicRoute: options.onPublicRoute,
    consolePage: options.consolePage,
    hubSettings,
    logger,
  });

  const ownerServer = createRestApp(logger);
  registerLocalOwnerServer(ownerServer, services);

  await logDelivery.start();
  const stopCleanup = startLogCleanup({
    dir: paths.logs,
    logger,
    /** Chooses local retention per log type based on whether Loki is configured. */
    retention: async (): Promise<Record<LogType, number>> =>
      (await integrations.find('loki'))
        ? {
            app: LOG_RETENTION_WITH_LOKI_DAYS,
            audit: LOG_RETENTION_WITH_LOKI_DAYS,
            'audit-inputs': LOG_RETENTION_WITH_LOKI_DAYS,
          }
        : {
            app: APP_LOG_DAYS,
            audit: retention.auditDays,
            'audit-inputs': retention.auditInputsDays,
          },
  });

  await backUpDaily(paths, logger);
  const stopBackups = scheduleDailyBackups(paths, logger);
  activity?.startCleanup(activityDays, logger);

  return {
    oauth,
    publicServer,
    ownerServer: ownerServer as unknown as FastifyInstance,
    close: async (): Promise<void> => {
      stopCleanup();
      await Promise.all([publicServer.close(), ownerServer.close()]);
      await Promise.all([logDelivery.close(), mcpService.close()]);
      await stopBackups();
      await activity?.close();
      await db.destroy();
      await rm(paths.ownerSocket, { force: true });
    },
  };
}

/** Creates the first key only when no Relay is paired yet, so a lost key is never replaced silently (BE-27). */
async function loadIdentity({ identity: file }: HubPaths, relays: RelayRepository): Promise<HubIdentityStore> {
  const identity = await HubIdentityStore.load(file);
  if (identity) {
    return identity;
  }
  if ((await relays.list()).some(({ publicKey }) => publicKey)) {
    throw identityErrors.missingHubKey(file);
  }
  return HubIdentityStore.create(file);
}
