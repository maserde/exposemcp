import { errors } from 'oidc-provider';

export const INVALID_LOGIN = 'Invalid or expired login';

export const connectionRefusals = {
  notListed: 'The owner of the Hub must add this email to the users list. Then connect the app again.',
  ownerLogin: 'The owner must log in to the Hub once first.',
  blocked: 'This client is blocked. Ask the owner of the Hub to unblock it.',
  noTools: 'This MCP has no known tools yet. Try again when it is online.',
} as const;

/** Sentences for the tool list of the consent page when the client will get no tools. */
export const consentEmptyTools = {
  owner: connectionRefusals.noTools,
  listed: 'The owner of the Hub has not given this user tools of this MCP.',
  blocked: connectionRefusals.blocked,
} as const;

export const ACCESS_DENIED = 'access_denied';

export const GROUP_NO_TOOLS = 'This group has no saved tools. Ask the owner to add tools to the group.';

export const GROUP_NO_VISIBLE_TOOLS = 'This group has no tools from exposed MCPs.';

export const SERVER_ERROR = 'server_error';

const REGISTRATION_LIMIT_ERROR = 'temporarily_unavailable';

export const oauthErrors = {
  /** Rejects an address outside the exposed catalog. */
  unknownResource: (): Error => new errors.InvalidTarget(),

  /** Rejects cleartext callbacks outside the local machine. */
  remoteHttpRedirect: (): Error => {
    // The metadata resolver wraps InvalidClientMetadata as invalid_client, losing the redirect-specific code.
    const error = new errors.OIDCProviderError(400, 'invalid_redirect_uri');
    error.allow_redirect = false;
    error.error_description = 'redirect_uris require HTTPS outside loopback';

    return error;
  },

  /** Blocks outbound requests without library address protection. */
  missingFetchProtection: (): Error => new Error('OAuth fetch protection is unavailable'),

  /** Rejects a symmetric key where an RSA public key is required. */
  invalidPublicKey: (): Error => new Error('OAuth verification requires an RSA public key'),

  /** Keeps a grant retryable during a provider outage. */
  providerUnavailable: (): Error => new errors.TemporarilyUnavailable('Login provider unavailable'),

  /** Rejects a repeated or expired token claim. */
  tokenAlreadyUsed: (): Error => new errors.InvalidGrant('Invalid or expired grant'),

  /** Refuses to promote an expired client registration. */
  registrationExpired: (): Error => new errors.InvalidGrant('Invalid or expired grant'),

  /** Signals exhaustion of the database registration quota. */
  registrationQuotaReached: (): Error => new errors.OIDCProviderError(429, REGISTRATION_LIMIT_ERROR),

  /** Supplies the public response for address throttling. */
  registrationRateLimited: (): { error: string; error_description: string } => ({
    error: REGISTRATION_LIMIT_ERROR,
    error_description: 'Registration limit reached',
  }),
};
