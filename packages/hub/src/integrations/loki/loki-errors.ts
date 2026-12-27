export const lokiErrors = {
  /** The Loki entry timestamp is not in the required UTC format. */
  invalidEntryTimestamp: (): Error => new Error('A Loki entry has an invalid UTC timestamp.'),
  /** Loki rejected the probe timestamp as too old. */
  probeTimestampTooOld: (): Error =>
    new Error('Loki rejected the current probe timestamp as too old. Check the Hub and Loki clocks.'),
  /** Only the network cause code is retained. */
  safeNetworkCause: (code: string): Error => new Error(code),
  /** The Loki URL is not a valid absolute address. */
  invalidAbsoluteUrl: (): Error => new Error('Loki URL must be a valid absolute HTTP or HTTPS address.'),
  /** The Loki URL uses an unsupported protocol or component. */
  unsupportedUrlParts: (): Error =>
    new Error('Loki URL must use HTTP or HTTPS without embedded credentials, a query or a fragment.'),
  /** The Loki basic authentication settings are invalid. */
  invalidBasicAuth: (): Error => new Error('Loki basic auth requires a username without a colon and a password.'),
  /** The Loki tenant ID has disallowed characters. */
  invalidTenantId: (): Error => new Error('Loki tenant ID must have only visible ASCII characters and no spaces.'),
  /** The Loki push did not finish before its deadline. */
  pushTimedOut: (): Error => new Error('Loki push timed out after 10 seconds.'),
  /** The push failed before a response could be used. */
  pushConnectionFailed: (cause: unknown): Error =>
    new Error('Loki push failed before receiving a usable response. Check the address and connection.', {
      cause,
    }),
  /** Loki rejected the credentials. */
  authenticationRejected: (): Error =>
    new Error('Loki push failed (HTTP 401): authentication rejected. Check the username and password.'),
  /** Loki denied permission to write. */
  pushAccessDenied: (): Error =>
    new Error('Loki push failed (HTTP 403): access denied. Check tenant and write permissions.'),
  /** Loki rate limited the push. */
  pushRateLimited: (): Error => new Error('Loki push failed (HTTP 429): rate limited.'),
  /** Loki blocked ingestion. */
  ingestionBlocked: (): Error => new Error('Loki push failed (HTTP 260): ingestion is blocked.'),
  /** Loki did not return the required acknowledgment. */
  unexpectedAcknowledgment: (status: number): Error =>
    new Error(`Loki push returned HTTP ${status} without the expected 204 acknowledgment.`),
  /** Loki returned an unexpected failure status. */
  pushFailed: (status: number): Error => new Error(`Loki push failed (HTTP ${status}).`),
};
