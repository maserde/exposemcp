import type { LogEvent } from '@exposemcp/shared';

const DAY_SECONDS = 24 * 60 * 60;

export const AUTHORIZATION_CODE_LIFETIME_SECONDS = 60;

export const LOGIN_ATTEMPT_LIFETIME_SECONDS = 10 * 60;

export const ACCESS_TOKEN_LIFETIME_SECONDS = 10 * 60;

export const REFRESH_TOKEN_LIFETIME_SECONDS = 30 * DAY_SECONDS;

export const GRANT_LIFETIME_SECONDS = 365 * DAY_SECONDS;

export const REFRESH_TOKEN_REUSE_WINDOW_MS = 30_000;

export const LOGIN_CHECK_CACHE_MS = 30_000;

export const UNUSED_REGISTRATION_LIFETIME_SECONDS = 3600;

export const REGISTRATION_WINDOW_MS = 3_600_000;

export const MAX_REGISTRATIONS_PER_ADDRESS = 20;

export const MAX_TRACKED_REGISTRATION_ADDRESSES = 10_000;

export const MAX_UNUSED_REGISTRATIONS = 1000;

export const EXPIRED_RECORD_BATCH_SIZE = 500;

export const RECORD_CLEANUP_INTERVAL_MS = 60_000;

export const OAUTH_KEYS_SETTING = 'oauth_keys';

export const COOKIE_SECRET_BYTES = 32;

export const PAGE_NONCE_BYTES = 32;

/** Styles the browser pages (BE-104). A new version needs a new hash, or browsers refuse the file. */
export const TAILWIND_SCRIPT = {
  url: 'https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5/dist/index.global.js',
  integrity: 'sha384-t+qLIxS5zM/KF99/doWY+dxTsavdvgayaZt8A9ntLsUjEkiXzYl5M3Ij8zVFPL9j',
} as const;

export const SIGNING_ALGORITHM = 'RS256';

export const MCP_SCOPE = 'mcp';

export const OAUTH_SCOPES = ['openid', 'profile', 'email', 'offline_access', MCP_SCOPE];

export const CLIENT_SNAPSHOT_MODEL = 'ConsentClient';

export const PENDING_LOGIN_MODEL = 'PendingLogin';

export const LOGIN_PATH = '/oauth/login';

export const ATTEMPT_COOKIE_PREFIX = '__Host-oauth-attempt-';

export const ATTEMPT_COOKIE_OPTIONS = { path: '/', secure: true, httpOnly: true, sameSite: 'lax' } as const;

export const oauthRoutes = {
  authorization: '/oauth/authorize',
  token: '/oauth/token',
  registration: '/oauth/register',
  jwks: '/oauth/jwks',
  revocation: '/oauth/revoke',
};

export const AUTHORIZATION_SERVER_METADATA_PATH = '/.well-known/oauth-authorization-server';

export type TokenRefusalCode =
  'expired' | 'wrong_audience' | 'bad_signature' | 'invalid_token' | 'no_live_grant' | 'no_client';

export const oauthLogEvents = {
  connectionRefused: { event: 'client_connection_refused', message: 'The login cannot connect a client' },
  tokenRefused: { event: 'token_refused', message: 'Refused an invalid MCP access token' },
  registered: { event: 'oauth.registered', message: 'Registered an OAuth client' },
  loginStarted: { event: 'oauth.login', message: 'Started OAuth login' },
  allow: { event: 'oauth.allowed', message: 'Allowed OAuth access' },
  cancel: { event: 'oauth.cancelled', message: 'Refused OAuth access' },
  renewalRefused: { event: 'oauth.refused', message: 'Ended a refused OAuth login' },
  providerUnavailable: { event: 'oauth.unavailable', message: 'Login provider unavailable' },
  unexpectedError: { event: 'oauth.error', message: 'OAuth operation failed' },
  registrationLimited: { event: 'oauth.limit', message: 'Registration limit reached' },
} satisfies Record<string, LogEvent>;
