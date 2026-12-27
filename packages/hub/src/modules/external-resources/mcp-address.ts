export const MCP_PATH = '/mcp';

/** Builds the public MCP address used by clients and as the OAuth audience. */
export function mcpResourceUrl(hostname: string): string {
  return `https://${hostname}${MCP_PATH}`;
}
