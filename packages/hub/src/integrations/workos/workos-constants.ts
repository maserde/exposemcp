import type { LogEvent } from '@exposemcp/shared';

const workosFailedEvent = 'workos_failed';
const tokenRefusedEvent = 'token_refused';

export const FRESH_LOGIN_MAX_AGE_SECONDS = 0;
export const INVALID_GRANT = 'invalid_grant';

export const workosLogEvents = {
  loginStarted: { event: 'workos_login_started', message: 'Created the AuthKit login URL' },
  loginStartFailed: { event: workosFailedEvent, message: 'Could not start AuthKit login' },
  loginFinished: { event: 'workos_login_finished', message: 'Completed AuthKit login' },
  loginFailed: { event: workosFailedEvent, message: 'Could not complete AuthKit login' },
  loginActive: { event: 'workos_login_active', message: 'WorkOS renewed the login' },
  loginRefused: { event: 'workos_login_refused', message: 'WorkOS refused login renewal' },
  loginCheckFailed: { event: workosFailedEvent, message: 'Could not check the WorkOS login' },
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
