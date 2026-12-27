import type { LogEvent } from '@exposemcp/shared';

export const mcpEndpointLogEvents = {
  mcpRequestError: { event: 'mcp_request_error', message: 'The MCP endpoint reported an error' },
  progressNotSent: { event: 'progress_not_sent', message: 'Could not send progress to the client' },
  activitySaveFailed: { event: 'activity_save_failed', message: 'Could not save tool call activity' },
  toolAuditFailed: { event: 'tool_audit_failed', message: 'Could not audit the tool call' },
} as const satisfies Record<string, LogEvent>;

export const SESSION_HEADER = 'mcp-session-id';

export const mcpAuthorizationLogEvents = {
  clientNeedsApproval: { event: 'client_needs_approval', message: 'A new client waits for approval' },
  credentialLastUsedFailed: {
    event: 'credential_last_used_failed',
    message: 'Could not save when the credential was last used',
  },
  userLinked: { event: 'user_linked', message: 'Linked a listed user' },
  clientRecognized: { event: 'client_recognized', message: 'A known client app registered again' },
} as const satisfies Record<string, LogEvent>;

/** Requests offline access so clients can renew access without another login. */
export const OAUTH_SCOPES = ['openid', 'profile', 'email', 'offline_access'];
export const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';
/** Caps pending client registrations so unknown clients cannot fill the database. */
export const MAX_PENDING_CLIENTS = 100;
export const CREDENTIAL_LAST_USED_INTERVAL_MS = 5 * 60_000;
