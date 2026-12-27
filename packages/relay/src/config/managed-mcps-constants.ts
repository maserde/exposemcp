import type { LogEvent } from '@exposemcp/shared';

export const managedConfigConstants = { indentSpaces: 2, revisionKeyBytes: 32 } as const;
export const managedConfigLogEvents = {
  started: { event: 'mcp_management_started', message: 'Started an MCP configuration operation' },
  finished: { event: 'mcp_management_finished', message: 'Finished an MCP configuration operation' },
  refused: { event: 'mcp_management_refused', message: 'Refused an MCP configuration operation' },
  failed: { event: 'mcp_management_failed', message: 'Could not complete the MCP configuration operation' },
  pairingFailed: { event: 'mcp_management_pairing_failed', message: 'Could not read the current pairing' },
  secretReadFailed: { event: 'mcp_management_secret_read_failed', message: 'Could not read a supplied MCP secret' },
  cleanupFailed: { event: 'mcp_management_cleanup_failed', message: 'Could not clean up MCP ownership records' },
  provenanceUnreadable: {
    event: 'mcp_management_provenance_unreadable',
    message: 'Could not read MCP ownership records',
  },
  rollbackFailed: { event: 'mcp_management_rollback_failed', message: 'Could not restore the MCP ownership file' },
  applyFailed: { event: 'mcp_management_apply_failed', message: 'Could not apply the saved MCP configuration' },
} as const satisfies Record<string, LogEvent>;
