import type { LogEvent } from '@exposemcp/shared';

const workosFailedEvent = 'workos_failed';
const tokenRefusedEvent = 'token_refused';

export const workosLogEvents = {
  tokenRefused: { event: tokenRefusedEvent, message: 'Refused a token that is not valid' },
  tokenIdentityClaimsInvalid: {
    event: tokenRefusedEvent,
    message: 'Refused a token with an invalid sub or client_id claim',
  },
  tokenCheckFailed: { event: workosFailedEvent, message: 'Could not check a token' },
  metadataReadFailed: { event: workosFailedEvent, message: 'Could not read the AuthKit metadata' },
  clientAppsReadFailed: { event: workosFailedEvent, message: 'Could not read the client apps' },
  userReadFailed: { event: workosFailedEvent, message: 'Could not read a user' },
} as const satisfies Record<string, LogEvent>;

export const WORKOS_TIMEOUT_MS = 10_000;

export const MAX_CLIENT_PAGES = 10;

export const MCP_TOKEN_CLOCK_TOLERANCE_SECONDS = 30;
export const WORKOS_CLIENT_PAGE_SIZE = 100;
