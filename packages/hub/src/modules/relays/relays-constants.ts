import type { LogEvent } from '@exposemcp/shared';

export const relaysLogEvents = {
  relayCreated: { event: 'relay_created', message: 'Created a Relay' },
  pairingTokenCreated: { event: 'pairing_token_created', message: 'Created a pairing token' },
  relayPaired: { event: 'relay_paired', message: 'Paired a Relay' },
  relayKeyChangeRefused: { event: 'relay_key_change_refused', message: 'Refused a key change of a Relay' },
  relayKeyChanged: { event: 'relay_key_changed', message: 'Changed the key of a Relay' },
  relayUnpaired: { event: 'relay_unpaired', message: 'Unpaired a Relay' },
  hubKeyChanged: { event: 'hub_key_changed', message: 'Changed the key of the Hub' },
  relayConnectionError: { event: 'relay_connection_error', message: 'The Relay connection had an error' },
  relayRefused: { event: 'relay_refused', message: 'Refused a Relay connection' },
  relayMessageInvalid: { event: 'relay_message_invalid', message: 'The Relay sent a message that is not valid' },
  relayDisconnected: { event: 'relay_disconnected', message: 'The Relay disconnected' },
  relayConnected: { event: 'relay_connected', message: 'The Relay connected' },
  managementSent: { event: 'relay_management_sent', message: 'Sent an MCP management operation' },
  managementResult: { event: 'relay_management_result', message: 'Finished an MCP management operation' },
  managementSendFailed: {
    event: 'relay_management_send_failed',
    message: 'Could not sign or send the MCP management operation',
  },
  encryptionKeyInvalid: { event: 'relay_encryption_key_invalid', message: 'The Relay encryption key proof failed' },
  relayManagementLevelChanged: {
    event: 'relay_management_level_changed',
    message: 'The Relay reported a different management level',
  },
} as const satisfies Record<string, LogEvent>;

export const PAIRING_TOKEN_MINUTES = 15;

export const relayCloseReasons = {
  unpaired: 'unpaired',
  invalidMessage: 'invalid message',
  replaced: 'replaced by a new connection',
} as const;

export const relayNameConflict = {
  postgresConstraint: 'relays_name_key',
  sqliteMessage: 'UNIQUE constraint failed: relays.name',
} as const;

export const PAIRING_TOKEN_RANDOM_BYTES = 32;

export const relayManagementLimits = { responseTimeoutMs: 15_000, pendingPerRelay: 20 } as const;
