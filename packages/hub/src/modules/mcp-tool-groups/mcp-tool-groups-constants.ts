import type { LogEvent } from '@exposemcp/shared';

const mcpToolGroupChangeMessage = 'Changed an MCP tool group';

export const mcpToolGroupLogEvents = {
  mcpToolGroupCreated: { event: 'mcp_tool_group_created', message: mcpToolGroupChangeMessage },
  mcpToolGroupChanged: { event: 'mcp_tool_group_changed', message: mcpToolGroupChangeMessage },
  mcpToolGroupRemoved: { event: 'mcp_tool_group_removed', message: mcpToolGroupChangeMessage },
} as const satisfies Record<string, LogEvent>;

export const MAX_GROUP_LABEL_CHARS = 100;

export const MCP_TOOL_GROUPS_PATH = '/api/v1/mcp-tool-groups';
