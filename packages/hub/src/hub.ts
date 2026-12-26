import { rm } from 'node:fs/promises';
import { appendLogLine, startLogCleanup } from '@exposemcp/shared';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { AccessGroupService } from './access/access-group-service.ts';
import { AutoApproval } from './access/auto-approval.ts';
import { CredentialRepository } from './access/credential-repository.ts';
import { CredentialService } from './access/credential-service.ts';
import { McpAuthorizer } from './access/mcp-authorizer.ts';
import { McpRepository } from './access/mcp-repository.ts';
import { McpService } from './access/mcp-service.ts';
import { UserRepository } from './access/user-repository.ts';
import { UserService } from './access/user-service.ts';
import { openActivity } from './activity/activity-store.ts';
import { AuditLog } from './audit/audit-log.ts';
import { backUpDaily, migrateHubDatabase, scheduleDailyBackups } from './db/backup-database.ts';
import { PairingTokenRepository } from './db/pairing-token-repository.ts';
import { RelayRepository } from './db/relay-repository.ts';
import { ExternalResourceRepository } from './external-resources/external-resource-repository.ts';
import { PublicAddresses } from './external-resources/public-addresses.ts';
import { registerLocalOwnerServer } from './http/owner-routes.ts';
import { createPublicServer } from './http/public-server.ts';
import { createRestApp } from './http/rest-app.ts';
import { HubIdentityStore } from './identity/hub-identity-store.ts';
import { OwnerLogin } from './login/owner-login.ts';
import { LogDelivery } from './loki/log-delivery.ts';
import type { HubPaths } from './paths.ts';
import { RelayConnections } from './relays/relay-connections.ts';
import { RelayService } from './relays/relay-service.ts';
import { HubSettingsStore } from './settings/hub-settings.ts';
import { IntegrationService } from './settings/integration-service.ts';
import { Integrations } from './settings/integrations.ts';
import { loadEncryption } from './settings/load-encryption.ts';
import { SettingsRepository } from './settings/settings-repository.ts';
import { type WorkOsApi, WorkOsConnection } from './workos/workos-connection.ts';

/** How long daily files stay without Loki. With Loki, all of them stay for `WITH_LOKI_DAYS` (BE-22, BE-23). */
export interface AuditRetention {
  auditDays: number;
  auditInputsDays: number;
}
export const DEFAULT_RETENTION: AuditRetention = { auditDays: 90, auditInputsDays: 30 };
export const DEFAULT_ACTIVITY_DAYS = 30;
const WITH_LOKI_DAYS = 7;
const APP_LOG_DAYS = 7;

export interface HubOptions {
  paths: HubPaths;
  logger: Logger;
  retention?: AuditRetention;
  activityDays?: number;
  /** Another address of the WorkOS API. Only used in tests. */
  workosApi?: WorkOsApi;
  /** Another address of the Cloudflare API. Only used in tests. */
  cloudflareUrl?: string;
}

export interface Hub {
  publicServer: FastifyInstance;
  /** Listens only on a local socket. Whoever can reach it already controls the Hub (BE-16). */
  ownerServer: FastifyInstance;
  close: () => Promise<void>;
}

export async function createHub(options: HubOptions): Promise<Hub> {
  const { paths, logger, retention = DEFAULT_RETENTION, workosApi, cloudflareUrl } = options;
  const activityDays = options.activityDays ?? DEFAULT_ACTIVITY_DAYS;
  if (!Number.isSafeInteger(activityDays) || activityDays < 1) {
    throw new Error('ACTIVITY_DAYS must be a whole number of at least 1.');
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
  const audit = new AuditLog({
    dir: paths.logs,
    logger,
    append: appendLogLine,
    encrypt: (text) => encryption.encrypt(text),
  });

  const connections = new RelayConnections({
    identity: () => identity.current,
    findPublicKey: async (relayId) => (await relays.findById(relayId))?.publicKey ?? null,
    onMcps: (relayId, summaries) => mcpService.saveReported(relayId, summaries),
    logger,
  });
  const addresses = new PublicAddresses({
    saved: new ExternalResourceRepository(db),
    settings,
    hubSettings,
    integrations,
    mcps,
    workos,
    tunnelTokenFile: paths.tunnelToken,
    logger,
    cloudflareUrl,
  });
  const mcpService = new McpService({ mcps, connections, hubSettings, addresses, logger });
  const logDelivery = new LogDelivery({
    dir: paths.logs,
    checkpointFile: paths.lokiCheckpoint,
    integrations,
    encryption,
  });
  const users = new UserRepository(db);
  const autoApproval = new AutoApproval({
    settings,
    mcps,
    credentials,
    hubSettings,
    audit,
    logger,
  });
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
    autoApproval,
    userService: new UserService({ users, db, hubSettings, logger }),
    accessGroupService: new AccessGroupService(db, logger),
    integrationService: new IntegrationService({ integrations, workos, addresses, logDelivery, logger }),
    addresses,
    audit,
  };

  const publicServer = createPublicServer({
    ...services,
    relays: connections,
    authorizer: new McpAuthorizer({ mcps, credentials, workos, autoApproval, users, hubSettings, logger }),
    workos,
    login: new OwnerLogin({ hubSettings, encryption, workos, logger }),
    hubSettings,
    logger,
  });
  const ownerServer = createRestApp(logger);
  registerLocalOwnerServer(ownerServer, services);

  await logDelivery.start();
  const stopCleanup = startLogCleanup({
    dir: paths.logs,
    logger,
    retention: async () =>
      (await integrations.find('loki'))
        ? { app: WITH_LOKI_DAYS, audit: WITH_LOKI_DAYS, 'audit-inputs': WITH_LOKI_DAYS }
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
    publicServer,
    ownerServer: ownerServer as unknown as FastifyInstance,
    close: async () => {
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
    throw new Error(
      `The key of the Hub is missing (${file}). Restore it from a backup. Or run "docker compose run --rm hub hub identity create", and then pair every Relay again.`,
    );
  }
  return HubIdentityStore.create(file);
}
