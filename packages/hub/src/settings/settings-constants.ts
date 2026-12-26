import type { LogEvent } from '@exposemcp/shared';

const integrationTestFailedEvent = 'integration_test_failed';

export const settingsLogEvents = {
  integrationSaved: { event: 'integration_saved', message: 'Saved the settings of an integration' },
  integrationDeleted: { event: 'integration_deleted', message: 'Deleted the settings of an integration' },
  lokiTestFailed: { event: integrationTestFailedEvent, message: 'The Loki settings do not work' },
  cloudflareTestFailed: { event: integrationTestFailedEvent, message: 'The Cloudflare settings do not work' },
  workosTestFailed: { event: integrationTestFailedEvent, message: 'The WorkOS settings do not work' },
} as const satisfies Record<string, LogEvent>;

export const HUB_SETTINGS_NAME = 'hub';
