import type { AccessResponse, CliAccessInput } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import type { AccessGroupResponse } from '@exposemcp/hub/modules/access-groups/access-group-schemas.ts';
import { ACCESS_GROUPS_PATH } from '@exposemcp/hub/modules/access-groups/access-groups-constants.ts';
import { MCPS_PATH } from '@exposemcp/hub/modules/mcps/mcps-constants.ts';
import { cliErrors } from './cli-errors.ts';
import { type CommandInput, findOne } from './command.ts';
import { listMcps, type Tool } from './mcp-commands.ts';

export type McpAccess = AccessResponse[number];
export type AccessGroup = AccessGroupResponse;

export const GROUP_USAGE = '[--access-group <group>]...';

/** Fetches all access groups through the paginated owner API. */
export const listGroups = ({ api }: CommandInput): Promise<AccessGroup[]> => api.list<AccessGroup>(ACCESS_GROUPS_PATH);

/** Formats access group IDs as names in input order, using a fallback for removed groups. */
export function groupLabels(groups: AccessGroup[], ids: string[]): string {
  return ids.map((id) => groups.find((group) => group.id === id)?.name ?? 'removed access group').join(', ');
}

/** Resolves access group names or IDs from CLI options and drops duplicate memberships. */
export async function readGroupIds(input: CommandInput): Promise<string[]> {
  const groups = await listGroups(input);
  return [...new Set(input.options['access-group']?.map((ref) => findOne(groups, 'access group', ref).id))];
}

/** Requires an MCP or access group and rejects tool options when no MCP is specified. */
export function requireAccessChoice({ options }: CommandInput): void {
  if (!options.mcp?.length) {
    if (options.tool) {
      throw cliErrors.toolNeedsMcp();
    }
    if (options['future-tools']) {
      throw cliErrors.futureToolsNeedMcp();
    }
    if (!options['access-group']?.length) {
      throw cliErrors.mcpOrGroupRequired();
    }
  }
}

export const ACCESS_USAGE = '--mcp <mcp>... [--tool <name>]... [--future-tools]';

/** Reads `--mcp`, `--tool` and `--future-tools`. Without `--tool`, all current tools are allowed (BE-21). */
export async function resolveCliAccessInput(
  input: CommandInput,
  defaultMcpId: string | null = null,
): Promise<CliAccessInput[]> {
  const { mcp = defaultMcpId ? [defaultMcpId] : [], tool, 'future-tools': includeFutureTools = false } = input.options;
  if (mcp.length === 0) {
    throw cliErrors.mcpOptionRequired();
  }
  if (tool && mcp.length > 1) {
    throw cliErrors.toolNeedsOneMcp();
  }
  const known = await listMcps(input);
  return Promise.all(
    mcp.map(async (ref) => {
      const { id: mcpId } = findOne(known, 'MCP', ref);
      if (!tool) {
        return { mcpId, includeFutureTools };
      }
      const tools = await input.api.list<Tool>(`${MCPS_PATH}/${mcpId}/tools`);
      return { mcpId, includeFutureTools, toolIds: tool.map((name) => findOne(tools, 'tool', name).id) };
    }),
  );
}
