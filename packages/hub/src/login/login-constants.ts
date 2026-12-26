import type { LogEvent } from '@exposemcp/shared';

export const loginLogEvents = {
  loginFailed: { event: 'login_failed', message: 'WorkOS did not accept the login' },
  loginStarted: { event: 'login_started', message: 'Started console login' },
  loginRefused: { event: 'login_refused', message: 'Refused console login' },
  loginFinished: { event: 'login_finished', message: 'Finished console login' },
  sessionUnavailable: { event: 'login_session_unavailable', message: 'WorkOS did not return a sealed session' },
  loginCookieInvalid: { event: 'login_cookie_invalid', message: 'The login cookie could not be read' },
} as const satisfies Record<string, LogEvent>;

export const LOGIN_MAX_AGE_SECONDS = 0;

export const loginRefusalReasons = {
  unverifiedEmail: 'unverified_email',
  unlistedEmail: 'unlisted_email',
  linkedToAnotherAccount: 'linked_to_another_account',
  linkLost: 'link_lost',
  staleAuthentication: 'stale_authentication',
} as const;

export const SESSION_COOKIE = '__Host-hub_session';

export const EMAIL_IN_PROVIDER_MESSAGE = /[^\s<>"',;:()]+@[^\s<>"',;:()]+/g;

export const ATTEMPT_COOKIE = '__Host-hub_login';

export const FRESH_LOGIN_MS = 10 * 60_000;

export const CALLBACK_PATH = '/auth/callback';

export const LOGIN_TIME_LIMIT_MS = 10 * 60_000;
