import type { LogEvent } from '@exposemcp/shared';

export const mcpLogEvents = {
  output: { event: 'mcp_output', message: 'MCP output' },
  toolsChanged: { event: 'mcp_tools_changed', message: 'MCP tool list changed' },
  connecting: {
    event: 'mcp_connecting',
    message: 'Connecting to the MCP. The first start can take minutes, because it may download a package',
  },
  connected: { event: 'mcp_connected', message: 'Connected to the MCP' },
  listenerFailed: { event: 'mcp_listener_failed', message: 'MCP change listener failed' },
  disconnected: { event: 'mcp_disconnected', message: 'Disconnected from the MCP' },
  connectFailed: { event: 'mcp_connect_failed', message: 'Could not connect to the MCP' },
  stopFailed: { event: 'mcp_stop_failed', message: 'Could not stop an MCP cleanly' },
} as const satisfies Record<string, LogEvent>;

export const mcpLimits = {
  healthCheckIntervalMs: 15_000,
  healthCheckTimeoutMs: 10_000,
  retryBackoffFactor: 2,
  retryJitterDivisor: 4,
  firstRetryMs: 1_000,
  maxRetryMs: 30_000,
  maxOutputLines: 10,
  maxOutputLineChars: 2_000,
  urlConnectTimeoutMs: 30_000,
  stdioConnectTimeoutMs: 5 * 60_000,
  /** Some older MCPs never answer the question for their version. The SDK then uses the older protocol. */
  stdioProbeTimeoutMs: 10_000,
  toolTimeoutMs: 2 * 60 * 60 * 1_000,
  /** Shorter values are settings such as "true" or "1". Masking them would make the log unreadable. */
  minLiteralSecretChars: 8,
  minManagedSecretChars: 1,
  minVariableSecretChars: 4,
  maxMcpMessageChars: 2_000,
  maxErrorCodeChars: 64,
} as const;

export const mcpDiagnosticMessages = {
  unknownError: 'The MCP failed with an unknown error.',
  redacted: '[redacted]',
  /** Formats an HTTP status without including the response body. */
  httpStatus: (status: number | undefined): string => `MCP endpoint returned HTTP ${status}.`,
} as const;

export const mcpNetworkErrorCodes: ReadonlySet<string> = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
] as const);
