import type { LogEvent } from '@exposemcp/shared';

export const REQUEST_TIMEOUT_SECONDS = 10;
export const DISCOVERY_LIFETIME_MS = 300_000;
export const FRESH_LOGIN_TOLERANCE_SECONDS = 60;
export const INVALID_GRANT = 'invalid_grant';
export const LOGIN_REQUIRED = 'login_required';
export const LOGIN_SCOPE = 'openid profile email';
export const OFFLINE_SCOPE = 'offline_access';
export const PKCE_METHOD = 'S256';
export const SAFE_PROVIDER_CODES = new Set([
  INVALID_GRANT,
  'invalid_client',
  'unauthorized_client',
  'invalid_request',
  'invalid_scope',
  'unsupported_grant_type',
  'server_error',
  'temporarily_unavailable',
  'access_denied',
]);

export const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
]);

export const SIGNING_ALGORITHMS = [
  'RS256',
  'ES256',
  'PS256',
  'RS384',
  'RS512',
  'ES384',
  'ES512',
  'PS384',
  'PS512',
  'EdDSA',
] as const;

export const oidcLogEvents = {
  loginStarted: { event: 'oidc_login_started', message: 'Created the login URL' },
  loginFinished: { event: 'oidc_login_finished', message: 'Validated the login' },
  loginRenewed: { event: 'oidc_renewed', message: 'Renewed the login' },
  loginRefused: { event: 'oidc_refused', message: 'The login is no longer valid for this subject' },
  invitationResolved: { event: 'oidc_invitation', message: 'Resolved invitation delivery' },
  settingsChecked: { event: 'oidc_settings', message: 'Checked the login provider settings' },
  operationFailed: { event: 'oidc_failed', message: 'The login provider operation failed' },
} satisfies Record<string, LogEvent>;
