import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { auditActors } from '@exposemcp/hub/audit/audit-constants.ts';
import { AuditLog } from '@exposemcp/hub/audit/audit-log.ts';
import { migrateHubDatabase } from '@exposemcp/hub/db/backup-database.ts';
import { testProvider } from '@exposemcp/hub/integrations/active-login-provider.ts';
import { type WorkOsApi, WorkOsConnection } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import type { HubPaths } from '@exposemcp/hub/paths.ts';
import { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { type IntegrationSettings, Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { loadEncryption } from '@exposemcp/hub/settings/load-encryption.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { appendLogLine, createLogger, fileSystemModes } from '@exposemcp/shared';
import type { Logger } from 'pino';
import pino from 'pino';
import { setupAuditEvents, setupDiagnosticMessages } from './setup-constants.ts';
import { setupErrors } from './setup-errors.ts';

interface HubAddress {
  publicUrl: string;
  ownerEmail: string;
}

export type SetupInput = HubAddress &
  (
    | { workos: IntegrationSettings<'workos'> }
    | { provider: 'oidc' | 'keycloak'; settings: IntegrationSettings<'oidc' | 'keycloak'> }
  );

// These functions run in the process of the CLI and work directly on the data, also when the Hub is not running (BE-43).
// A failure is shown by the CLI, so nothing is logged here.
const logger = pino({ level: 'silent' });

/** First setup, and also the way back when the login does not work any more (BE-12). */
export async function setUpHub(paths: HubPaths, input: SetupInput, workosApi?: WorkOsApi): Promise<void> {
  await withSettings(paths, async (settings) => {
    const encryption = await loadEncryption(paths.encryptionKey, settings);
    const integrations = new Integrations(settings, encryption);
    const workos = new WorkOsConnection(integrations, logger, workosApi);
    const hubSettings = new HubSettingsStore(settings, encryption);

    const { provider, values } = await testProvider(
      { integrations, workos, hubSettings, logger },
      'workos' in input ? 'workos' : input.provider,
      'workos' in input ? input.workos : input.settings,
      `${input.publicUrl}/auth/callback`,
    );

    await settings.transaction(async (saved) => {
      await new Integrations(saved, encryption).saveProvider(provider, values);
      await new HubSettingsStore(saved, encryption).setUp(input);
    });

    recordChange(paths, setupAuditEvents.hubSetUp, { publicUrl: input.publicUrl, ownerEmail: input.ownerEmail });
  });
}

/** Replaces a lost encryption key. Everything that was encrypted with the old one is removed, because nobody can read it. */
export async function replaceEncryptionKey(paths: HubPaths): Promise<void> {
  if (await Encryption.load(paths.encryptionKey)) {
    throw setupErrors.encryptionKeyAlreadyExists();
  }
  await withSettings(paths, async (settings) => {
    await settings.deleteAll();
    for (const file of await readdir(paths.logs)) {
      if (file.startsWith('audit-inputs-')) {
        await rm(join(paths.logs, file));
      }
    }
    await Encryption.create(paths.encryptionKey);
    recordChange(paths, setupAuditEvents.encryptionKeyReplaced, {});
  });
}

/** Runs an offline settings operation against a migrated Hub database and always closes the database afterward. */
async function withSettings(paths: HubPaths, run: (settings: SettingsRepository) => Promise<void>): Promise<void> {
  await mkdir(paths.logs, { recursive: true });
  const db = await migrateHubDatabase(paths, createLogger({ service: 'hub', dir: paths.logs, toStdout: false }));
  try {
    await run(new SettingsRepository(db));
  } finally {
    await db.destroy();
  }
}

/** Records an offline CLI action without logging secrets or writing to stdout. */
export function recordChange(
  { logs: dir }: HubPaths,
  event: string,
  details: Record<string, unknown>,
  auditLogger: Logger = logger,
): void {
  const audit = new AuditLog({
    dir,
    logger: auditLogger,
    append: appendLogLine,
    encrypt: async (text: string): Promise<string> => text,
  });
  audit.recordChange({ event, actor: auditActors.localCli, resourceId: 'hub', details });
}

/** Records an offline change without undoing it if the audit directory cannot be created. */
export async function recordOfflineChange(
  paths: HubPaths,
  event: string,
  details: Record<string, unknown>,
): Promise<void> {
  try {
    await mkdir(paths.logs, { recursive: true, mode: fileSystemModes.ownerOnlyDirectoryMode });
    recordChange(paths, event, details, createLogger({ service: 'hub', dir: paths.logs, toStdout: false }));
  } catch {
    process.stderr.write(setupDiagnosticMessages.auditDirectoryFailed);
  }
}
