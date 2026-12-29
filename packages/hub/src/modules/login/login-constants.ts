import type { LogEvent } from '@exposemcp/shared';

export const loginLogEvents = {
  logoutFailed: { event: 'logout_url_failed', message: 'Could not build the provider logout address' },
  cleanupFailed: { event: 'session_cleanup_failed', message: 'Could not delete expired console sessions' },
  loginStarted: { event: 'login_started', message: 'Started console login' },
  loginRefused: { event: 'login_refused', message: 'Refused console login' },
  loginFinished: { event: 'login_finished', message: 'Finished console login' },
  loginCookieInvalid: { event: 'login_cookie_invalid', message: 'The login cookie could not be read' },
} as const satisfies Record<string, LogEvent>;

export const SESSION_CHECK_INTERVAL_MS = 10 * 60_000;

export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60_000;

export const SESSION_CLEANUP_INTERVAL_MS = 60_000;

export const SESSION_CLEANUP_BATCH_SIZE = 100;

export const loginRefusalReasons = {
  unverifiedEmail: 'unverified_email',
  unlistedEmail: 'unlisted_email',
  linkedToAnotherAccount: 'linked_to_another_account',
  linkLost: 'link_lost',
  staleAuthentication: 'stale_authentication',
} as const;

export const SESSION_COOKIE = '__Host-hub_session';

export const ATTEMPT_COOKIE = '__Host-hub_login';

export const CALLBACK_PATH = '/auth/callback';

export const LOGIN_TIME_LIMIT_MS = 10 * 60_000;
