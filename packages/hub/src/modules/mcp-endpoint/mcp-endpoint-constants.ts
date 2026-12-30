import type { LogEvent } from '@exposemcp/shared';

export const mcpEndpointLogEvents = {
  mcpRequestError: { event: 'mcp_request_error', message: 'The MCP endpoint reported an error' },
  progressNotSent: { event: 'progress_not_sent', message: 'Could not send progress to the client' },
  activitySaveFailed: { event: 'activity_save_failed', message: 'Could not save tool call activity' },
  toolAuditFailed: { event: 'tool_audit_failed', message: 'Could not audit the tool call' },
} as const satisfies Record<string, LogEvent>;

export const SESSION_HEADER = 'mcp-session-id';

export const mcpAuthorizationLogEvents = {
  credentialLastUsedFailed: {
    event: 'credential_last_used_failed',
    message: 'Could not save when the credential was last used',
  },
  userLinked: { event: 'user_linked', message: 'Linked a listed user' },
} as const satisfies Record<string, LogEvent>;

/** Points clients to the protected resource discovery document. */
export const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';
export const CREDENTIAL_LAST_USED_INTERVAL_MS = 5 * 60_000;
