import type { LogEvent } from '@exposemcp/shared';

export const mcpEndpointLogEvents = {
  mcpRequestError: { event: 'mcp_request_error', message: 'The MCP endpoint reported an error' },
  progressNotSent: { event: 'progress_not_sent', message: 'Could not send progress to the client' },
  activitySaveFailed: { event: 'activity_save_failed', message: 'Could not save tool call activity' },
  toolAuditFailed: { event: 'tool_audit_failed', message: 'Could not audit the tool call' },
} as const satisfies Record<string, LogEvent>;

export const SESSION_HEADER = 'mcp-session-id';

export const MAX_TOOL_NAME_CHARS = 200;
