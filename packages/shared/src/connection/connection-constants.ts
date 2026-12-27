import type { LogEvent } from '@exposemcp/shared/logging/log-event.ts';
import { MIB_BYTES } from '@exposemcp/shared/size-constants.ts';

/** Raise this when a change breaks an older Hub or Relay (INF-03). */
export const RELAY_PROTOCOL_VERSION = 1;

/** Cloudflare closes a connection that is silent for 125 seconds (BE-25). */
export const HEARTBEAT_INTERVAL_MS = 25_000;
export const MAX_MESSAGE_BYTES = 16 * MIB_BYTES;
export const MAX_OPEN_CALLS = 100;
/** The size is above the largest request that the Hub accepts. */
export const managementLimits = { pendingPerRelay: 20, changeChars: 5 * MIB_BYTES } as const;
/** The Hub writes this text to its own log, so a Relay must not decide how long it is (BE-45). */
export const MAX_ERROR_MESSAGE_CHARS = 500;

export const HANDSHAKE_TIMEOUT_MS = 10_000;

/** WebSocket path the Relay uses to connect to the Hub. */
export const RELAY_CONNECTION_PATH = '/api/v1/relay-connection';
/** HTTP path the Relay uses to pair with the Hub. */
export const RELAY_PAIRING_PATH = '/api/v1/pairings';

/** WebSocket close codes from 4000 are free for applications. */
export const CLOSE_CODES = { replaced: 4000, refused: 4001, unpaired: 4003, protocolError: 4400 } as const;

export const callErrorCodes = {
  relayOffline: 'relay_offline',
  connectionLost: 'connection_lost',
  mcpNotFound: 'mcp_not_found',
  toolNotFound: 'tool_not_found',
  mcpUnavailable: 'mcp_unavailable',
  tooManyCalls: 'too_many_calls',
  messageTooLarge: 'message_too_large',
  cancelled: 'cancelled',
  internalError: 'internal_error',
} as const;

/** Maximum tool name length for logging only, never for authorization or dispatch. */
export const MAX_LOG_TOOL_NAME_CHARS = 200;

export const toolCallLogEvents = {
  started: { event: 'tool_call_started', message: 'Started a tool call' },
  finished: { event: 'tool_call_finished', message: 'Finished a tool call' },
  failed: { event: 'tool_call_failed', message: 'A tool call failed' },
} as const satisfies Record<string, LogEvent>;

export const HANDSHAKE_NONCE_CHARS = 43;
export const MAX_HANDSHAKE_RELAY_ID_CHARS = 100;
export const MAX_MESSAGE_ID_CHARS = 100;

export const MAX_PAIRING_TOKEN_CHARS = 200;

export const MAX_LOG_SCHEMA_ISSUES = 12;
export const MAX_LOG_SCHEMA_PATH_CHARS = 160;
