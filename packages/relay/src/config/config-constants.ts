import type { LogEvent, LogEventName } from '@exposemcp/shared';

const configMessageLogEvents = {
  missing: { event: 'mcp_config_missing', message: 'There is no mcp.json. Add it, and the Relay reads it by itself' },
  loaded: { event: 'mcp_config_loaded', message: 'Loaded mcp.json' },
  loadFailed: { event: 'mcp_config_failed', message: 'Could not read mcp.json or its .env file. Nothing was changed' },
} as const satisfies Record<string, LogEvent>;

export const configLogEvents = {
  ...configMessageLogEvents,
  invalidMcp: { event: 'mcp_config_invalid' } satisfies LogEventName,
} as const;
