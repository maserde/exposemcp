import type { LogEvent } from '@exposemcp/shared';

export const hubConnectionLogEvents = {
  connectionError: { event: 'hub_connection_error', message: 'The Hub connection had an error' },
  disconnected: { event: 'hub_disconnected', message: 'The Hub connection closed. Trying again' },
  authenticationFailed: { event: 'hub_authentication_failed', message: 'Could not connect to the Hub safely' },
  keyChanged: { event: 'hub_key_changed', message: 'The Hub has a new key, signed with the old one' },
  connected: { event: 'hub_connected', message: 'Connected to the Hub' },
  invalidManagementChange: { event: 'hub_management_change_invalid', message: 'The Hub sent an invalid MCP operation' },
  managementFailed: { event: 'hub_management_failed', message: 'The MCP operation failed unexpectedly' },
  managementProofRejected: { event: 'hub_management_proof_rejected', message: 'Rejected an MCP management proof' },
  tooManyManagementChanges: {
    event: 'hub_management_too_many',
    message: 'Refused an MCP operation, because too many are waiting',
  },
  invalidMessage: { event: 'hub_message_invalid', message: 'The Hub sent a message that is not valid' },
} as const satisfies Record<string, LogEvent>;

export const hubConnectionLimits = {
  retryBackoffFactor: 2,
  minRetryDelayFactor: 0.5,
  retryJitterDivisor: 2,
  handshakeReplyWaitFactor: 2,
  firstRetryMs: 500,
  maxRetryMs: 30_000,
} as const;
