import type { LogEvent } from '@exposemcp/shared';

const workosFailedEvent = 'workos_failed';

export const workosLogEvents = {
  tokenRefused: { event: 'token_refused', message: 'Refused a token that is not valid' },
  tokenCheckFailed: { event: workosFailedEvent, message: 'Could not check a token' },
  metadataReadFailed: { event: workosFailedEvent, message: 'Could not read the AuthKit metadata' },
  clientAppsReadFailed: { event: workosFailedEvent, message: 'Could not read the client apps' },
  userReadFailed: { event: workosFailedEvent, message: 'Could not read a user' },
} as const satisfies Record<string, LogEvent>;

export const WORKOS_TIMEOUT_MS = 10_000;

export const MAX_CLIENT_PAGES = 10;
