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
  disconnectApplicationsFailed: {
    event: workosFailedEvent,
    message: 'Could not remove a user authorization at WorkOS',
  },
  invitationStarted: { event: 'workos_invitation_started', message: 'Started sending a WorkOS invitation' },
  invitationSent: { event: 'workos_invitation_sent', message: 'WorkOS accepted the invitation request' },
  invitationFailed: { event: 'workos_invitation_failed', message: 'Could not send a WorkOS invitation' },
} as const satisfies Record<string, LogEvent>;

export const WORKOS_TIMEOUT_MS = 10_000;

export const MAX_CLIENT_PAGES = 10;

export const MCP_TOKEN_CLOCK_TOLERANCE_SECONDS = 30;
export const WORKOS_CLIENT_PAGE_SIZE = 100;

export const MAX_PROVIDER_CAUSE_DEPTH = 4;

export const SENSITIVE_PROVIDER_TEXT =
  /https?:\/\/[^\s<>"']+|\bsk_(?:test|live)_[\w-]+|[\p{L}\p{N}._%+!#$&'*=/^?`{|}~-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu;
