import type { LogEvent } from '@exposemcp/shared';

export const mcpLogEvents = {
  configurationRequestFailed: {
    event: 'mcp_configuration_request_failed',
    message: 'The MCP configuration request failed',
  },
  mcpChanged: { event: 'mcp_changed', message: 'Changed an MCP' },
  mcpDeleted: { event: 'mcp_deleted', message: 'Deleted an MCP' },
  toolsNeedReview: { event: 'tools_need_review', message: 'An MCP has new or changed tools' },
  mcpNotSaved: { event: 'mcp_not_saved', message: 'Could not save the tools of an MCP' },
} as const satisfies Record<string, LogEvent>;

export const MAX_MCP_HOSTNAME_CHARS = 253;
export const MCP_ID_PREFIX = 'mcp_';
export const MCPS_PATH = '/api/v1/mcps';
export const TOOLS_PATH = '/api/v1/tools';

export const MCP_CONFIGURATION_SEGMENT = '/configuration';
export const configurationValidationMessage = 'Use a valid MCP configuration request.';
