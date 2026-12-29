import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { checkProviderConnection, type ProviderCandidate } from '@exposemcp/hub/integrations/active-login-provider.ts';
import { type WorkOsApi, WorkOsConnection } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import { AUTO_APPROVAL_SETTING } from '@exposemcp/hub/modules/auto-approval/auto-approval-constants.ts';
import type { HubPaths } from '@exposemcp/hub/paths.ts';
import type { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import { type HubSettings, HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { Integrations, type ProviderIdentity } from '@exposemcp/hub/settings/integrations.ts';
import { loadEncryption } from '@exposemcp/hub/settings/load-encryption.ts';
import { HUB_SETTINGS_NAME, LOGIN_PROVIDER_SETTING } from '@exposemcp/hub/settings/settings-constants.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { fileExists } from '@exposemcp/shared';
import pino from 'pino';
import { requireStopped } from './hub-backup.ts';
import { recordOfflineChange } from './set-up-hub.ts';
import { setupAuditEvents } from './setup-constants.ts';
import { setupErrors } from './setup-errors.ts';

interface ChangeInput {
  readCandidate: () => Promise<ProviderCandidate>;
  confirm: (hostname: string, previous: ProviderIdentity, next: ProviderIdentity) => Promise<string>;
  workosApi?: WorkOsApi;
}

interface ConfirmedChange {
  hub: HubSettings;
  previous: ProviderIdentity;
  candidate: ProviderCandidate;
}

/** Compares the exact issuer spelling, including the path and trailing slash. */
function sameProvider(left: ProviderIdentity, right: ProviderIdentity): boolean {
  return left.name === right.name && left.identity === right.identity;
}

/** Rechecks the approved snapshot under a write lock and replaces all provider-bound state atomically. */
export async function replaceProvider(
  settings: SettingsRepository,
  encryption: Encryption,
  { hub, previous, candidate }: ConfirmedChange,
): Promise<void> {
  await settings.transaction(async (saved) => {
    await saved.lockHubSettings();

    const integrations = new Integrations(saved, encryption);
    const store = new HubSettingsStore(saved, encryption);
    const current = await store.find();
    const active = await integrations.activeProvider();
    if (!active || !sameProvider(active, previous) || current?.sessionPassword !== hub.sessionPassword) {
      throw setupErrors.setupChanged();
    }

    await saved.delete(previous.name);
    await saved.save(LOGIN_PROVIDER_SETTING, candidate.provider);
    await integrations.saveProvider(candidate.provider, candidate.values);

    await store.setUp(hub);
    await saved.delete(AUTO_APPROVAL_SETTING);
    await saved.clearProviderAccess();
  });
}

/** Tests the replacement without writing or migrating the database, then requires the exact Hub hostname. */
export async function changeLoginProvider(paths: HubPaths, input: ChangeInput): Promise<string> {
  await requireStopped(paths.ownerSocket, setupErrors.providerChangeWhileRunning);

  if (!(await fileExists(paths.database))) {
    throw setupErrors.missingSetup();
  }

  const db = openDatabase(paths.database);
  try {
    const settings = new SettingsRepository(db);
    if (!(await settings.find(HUB_SETTINGS_NAME))) {
      throw setupErrors.missingSetup();
    }

    const encryption = await loadEncryption(paths.encryptionKey, settings);
    const integrations = new Integrations(settings, encryption);
    const hub = await new HubSettingsStore(settings, encryption).find();
    const previous = await integrations.activeProvider();
    if (!hub || !previous) {
      throw setupErrors.missingSetup();
    }

    const candidate = await input.readCandidate();
    const next = candidate.provider;
    if (sameProvider(previous, next)) {
      throw setupErrors.sameProvider(next.name);
    }

    const logger = pino({ level: 'silent' });
    const workos = new WorkOsConnection(integrations, logger, input.workosApi);
    await checkProviderConnection({ workos, logger }, candidate, `${hub.publicUrl}/auth/callback`);

    const hostname = new URL(hub.publicUrl).hostname;
    if ((await input.confirm(hostname, previous, next)) !== hostname) {
      throw setupErrors.hostnameMismatch();
    }

    await requireStopped(paths.ownerSocket, setupErrors.providerChangeWhileRunning);
    await replaceProvider(settings, encryption, { hub, previous, candidate });

    await recordOfflineChange(paths, setupAuditEvents.loginProviderChanged, { previous, next });

    return hub.publicUrl;
  } finally {
    await db.destroy();
  }
}
