export const configLogEvents = {
  missing: { event: 'mcp_config_missing', message: 'There is no mcp.json. Add it, and the Relay reads it by itself' },
  loaded: { event: 'mcp_config_loaded', message: 'Loaded mcp.json' },
  loadFailed: { event: 'mcp_config_failed', message: 'Could not read mcp.json or its .env file. Nothing was changed' },
  invalidMcp: {
    event: 'mcp_config_invalid',
    /** Uses the specific validation error as the log message. */
    message: (detail: string): string => detail,
  },
} as const;
