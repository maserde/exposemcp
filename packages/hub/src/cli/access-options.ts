import { type CommandInput, findOne } from './command.ts';
import { listMcps, type Tool } from './mcp-commands.ts';

export interface McpAccess {
  mcpId: string;
  includeFutureTools: boolean;
  toolIds: string[];
}

export interface AccessGroup {
  id: string;
  name: string;
  access: McpAccess[];
  userCount: number;
  apiKeyCount: number;
}

export const GROUPS = '/api/v1/access-groups';
export const GROUP_USAGE = '[--access-group <group>]...';
export const ACCESS_OPTIONS = ['mcp', 'tool', 'future-tools'] as const;

export const listGroups = ({ api }: CommandInput) => api.list<AccessGroup>(GROUPS);

export function groupLabels(groups: AccessGroup[], ids: string[]): string {
  return ids.map((id) => groups.find((group) => group.id === id)?.name ?? 'removed access group').join(', ');
}

export async function readGroupIds(input: CommandInput): Promise<string[]> {
  const groups = await listGroups(input);
  return [...new Set(input.options['access-group']?.map((ref) => findOne(groups, 'access group', ref).id))];
}

export function requireAccessChoice({ options }: CommandInput): void {
  if (!options.mcp?.length) {
    if (options.tool) {
      throw new Error('--tool needs --mcp.');
    }
    if (options['future-tools']) {
      throw new Error('--future-tools needs --mcp.');
    }
    if (!options['access-group']?.length) {
      throw new Error('Add at least one MCP with --mcp <mcp> or one access group with --access-group <group>.');
    }
  }
}

export const ACCESS_USAGE = '--mcp <mcp>... [--tool <name>]... [--future-tools]';

/** Reads `--mcp`, `--tool` and `--future-tools`. Without `--tool`, all current tools are allowed (BE-21). */
export async function readAccess(input: CommandInput, defaultMcpId: string | null = null) {
  const { mcp = defaultMcpId ? [defaultMcpId] : [], tool, 'future-tools': includeFutureTools = false } = input.options;
  if (mcp.length === 0) {
    throw new Error('Add at least one MCP with --mcp <mcp>.');
  }
  if (tool && mcp.length > 1) {
    throw new Error('--tool works only with one --mcp.');
  }
  const known = await listMcps(input);
  return Promise.all(
    mcp.map(async (ref) => {
      const { id: mcpId } = findOne(known, 'MCP', ref);
      if (!tool) {
        return { mcpId, includeFutureTools };
      }
      const tools = await input.api.list<Tool>(`/api/v1/mcps/${mcpId}/tools`);
      return { mcpId, includeFutureTools, toolIds: tool.map((name) => findOne(tools, 'tool', name).id) };
    }),
  );
}
