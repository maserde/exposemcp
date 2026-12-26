import type { LogEvent } from '@exposemcp/shared';

export const loginLogEvents = {
  loginFailed: { event: 'login_failed', message: 'WorkOS did not accept the login' },
  loginRefused: { event: 'login_refused', message: 'Refused the login of a user who is not the owner' },
  loginFinished: { event: 'login_finished', message: 'The owner logged in' },
  loginCookieInvalid: { event: 'login_cookie_invalid', message: 'The login cookie could not be read' },
} as const satisfies Record<string, LogEvent>;

export const SESSION_COOKIE = '__Host-hub_session';

export const ATTEMPT_COOKIE = '__Host-hub_login';

export const FRESH_LOGIN_MS = 10 * 60_000;

export const CALLBACK_PATH = '/auth/callback';

export const LOGIN_TIME_LIMIT_MS = 10 * 60_000;
