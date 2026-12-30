import type { CliAccessInput } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import type { ApiKeyResponse, ClientResponse } from '@exposemcp/hub/modules/credentials/credential-schemas.ts';
import { API_KEYS_PATH, CLIENTS_PATH } from '@exposemcp/hub/modules/credentials/credentials-constants.ts';
import { MCP_TOOL_GROUPS_PATH } from '@exposemcp/hub/modules/mcp-tool-groups/mcp-tool-groups-constants.ts';
import { TOOLS_PATH } from '@exposemcp/hub/modules/mcps/mcps-constants.ts';
import { USERS_PATH } from '@exposemcp/hub/modules/users/users-constants.ts';
import { listGroups, type McpAccess, type McpToolGroup, resolveCliAccessInput } from './access-options.ts';
import { cliErrors } from './cli-errors.ts';
import type { CommandResult } from './command.ts';
import { type Command, type CommandInput, findOne, required, table, terminalText } from './command.ts';
import { listMcps, type Tool } from './mcp-commands.ts';
import { linkWarnings, readLinkWarnings, warnAboutAffected } from './mcp-group-link-warnings.ts';
import type { User } from './user-commands.ts';

interface GroupMembers {
  users: User[];
  apiKeys: ApiKeyResponse[];
  clients: ClientResponse[];
}

interface McpToolGroupDetails extends GroupMembers {
  group: McpToolGroup;
}

/** Resolves an MCP tool group by name or ID and fetches its current details. */
export async function findGroup(input: CommandInput): Promise<McpToolGroup> {
  const ref = required(input.args[0], 'the name of the MCP tool group');
  const { id } = findOne(await listGroups(input), 'MCP tool group', ref);
  return input.api.call<McpToolGroup>('GET', `${MCP_TOOL_GROUPS_PATH}/${id}`);
}

/** Finds users, keys and clients directly assigned to the group. */
async function groupMembers(input: CommandInput, { id }: McpToolGroup): Promise<GroupMembers> {
  const [users, keys, clients] = await Promise.all([
    input.api.list<User>(USERS_PATH),
    input.api.list<ApiKeyResponse>(API_KEYS_PATH),
    input.api.list<ClientResponse>(CLIENTS_PATH),
  ]);

  return {
    users: users.filter((user) => user.mcpToolGroupIds.includes(id)),
    apiKeys: keys.filter((key) => key.mcpToolGroupIds?.includes(id)),
    clients: clients.filter((client) => client.mcpToolGroupIds?.includes(id)),
  };
}

/** Identifies affected clients by ID as their display names are self-selected. */
function memberLines({ users, apiKeys, clients }: GroupMembers): string {
  return [
    `Users: ${users.map(({ email }) => email).join(', ') || 'none'}`,
    `API keys: ${apiKeys.map(({ name }) => terminalText(name)).join(', ') || 'none'}`,
    `Clients: ${clients.map(({ name, id }) => `${terminalText(name)} (${id})`).join(', ') || 'none'}`,
  ].join('\n');
}

/** Shows the address of the link, or the saved address while the link is off (BE-100). */
function linkLine({ link }: McpToolGroup): string {
  if (link.enabled) {
    return `Link: ${link.url}`;
  }

  return link.url === null ? 'Link: off' : `Link: off (saved address: ${link.url})`;
}

/** Shows the readable text of the group, or a dash when there is none. */
function labelLine({ label }: McpToolGroup): string {
  return `Label: ${label === null ? '-' : terminalText(label)}`;
}

/** Writes the access change to the Hub and shows the link warnings that the new state needs. */
async function saveAccess(
  input: CommandInput,
  group: McpToolGroup,
  access: (McpAccess | CliAccessInput)[],
  describe: (saved: McpToolGroup) => string,
): Promise<CommandResult<McpToolGroup>> {
  // The owner sees the reach of the change before it is saved. Nothing waits for an answer.
  warnAboutAffected(group);

  const data = await input.api.call<McpToolGroup>('PATCH', `${MCP_TOOL_GROUPS_PATH}/${group.id}`, {
    access,
    expectedAccess: group.access,
  });
  const warnings = await readLinkWarnings(input, data, { includeMixedGroup: false });

  return { data, text: describe(data), warnings };
}

/** Changes one listed user or API key membership, checking the expected memberships only when writing. */
async function changeMembership(input: CommandInput, assign: boolean): Promise<CommandResult<User | ApiKeyResponse>> {
  const { user, key } = input.options;
  if ((user === undefined) === (key === undefined)) {
    throw cliErrors.userOrKeyRequired();
  }
  const group = await findGroup(input);
  const path = user === undefined ? API_KEYS_PATH : USERS_PATH;
  const target =
    user === undefined
      ? findOne(await input.api.list<ApiKeyResponse>(path), 'API key', key)
      : findOne(
          (await input.api.list<User>(path)).map((item) => ({ ...item, name: item.email })),
          'user',
          user.toLowerCase(),
        );
  const before = target.mcpToolGroupIds ?? [];
  const itemPath = `${path}/${target.id}`;
  const data =
    assign === before.includes(group.id)
      ? await input.api.call<User | ApiKeyResponse>('GET', itemPath)
      : await input.api.call<User | ApiKeyResponse>('PATCH', itemPath, {
          expectedMcpToolGroupIds: before,
          mcpToolGroupIds: assign ? [...before, group.id] : before.filter((id) => id !== group.id),
        });
  const label = user === undefined ? `API key "${target.name}"` : `user ${target.name}`;
  return {
    data,
    text: assign
      ? `${label} is in the MCP tool group "${group.name}".`
      : `${label} is not in the MCP tool group "${group.name}".`,
  };
}

export const mcpToolGroupCommands: Record<string, Command> = {
  'mcp-tool-groups list': {
    help: 'Show the MCPs and counts of users, API keys and clients for each MCP tool group',
    run: async (input: CommandInput): Promise<CommandResult<McpToolGroup[]>> => {
      const [data, mcps] = await Promise.all([listGroups(input), listMcps(input)]);
      const rows = data.map(
        ({ name, access, userCount, apiKeyCount, clientCount, link, id }) =>
          [
            name,
            access.map(({ mcpId }) => mcps.find((mcp) => mcp.id === mcpId)?.name ?? 'removed MCP').join(', ') ||
              'no MCP',
            `${userCount} ${userCount === 1 ? 'user' : 'users'}`,
            `${apiKeyCount} API ${apiKeyCount === 1 ? 'key' : 'keys'}`,
            `${clientCount} ${clientCount === 1 ? 'client' : 'clients'}`,
            link.enabled ? link.url : null,
            id,
          ] as const,
      );
      return {
        data,
        text: table(
          ['Name', 'MCPs', 'Users', 'API keys', 'Clients', 'Link', 'ID'],
          rows,
          'There are no MCP tool groups yet.',
        ),
      };
    },
  },
  'mcp-tool-groups show': {
    args: [['<group>', 'MCP tool group name or ID']],
    help: 'Show the MCPs, tools, users, API keys and clients of an MCP tool group',
    run: async (input: CommandInput): Promise<CommandResult<McpToolGroupDetails>> => {
      const group = await findGroup(input);
      const [members, mcps, tools] = await Promise.all([
        groupMembers(input, group),
        listMcps(input),
        input.api.list<Tool>(TOOLS_PATH),
      ]);
      const rows = group.access.map(
        ({ mcpId, toolIds, includeFutureTools }) =>
          [
            mcps.find(({ id }) => id === mcpId)?.name ?? 'removed MCP',
            group.prefixes.find((entry) => entry.mcpId === mcpId)?.prefix ?? null,
            toolIds.map((id) => tools.find((tool) => tool.id === id)?.name ?? 'removed tool').join(', ') || 'no tools',
            `future tools: ${includeFutureTools ? 'yes' : 'no'}`,
          ] as const,
      );
      const mcpTable = table(['MCP', 'Prefix', 'Tools', 'Future tools'], rows, 'No MCP.');
      const heading = `MCP tool group "${group.name}"\n${labelLine(group)}\n${linkLine(group)}`;
      return {
        data: { group, ...members },
        text: `${heading}\nMCPs:\n${mcpTable}\n${memberLines(members)}`,
        warnings: linkWarnings({ group, mcps, tools }, { includeMixedGroup: false }),
      };
    },
  },
  'mcp-tool-groups create': {
    args: [['<name>', 'Name of the new MCP tool group']],
    help: 'Create an empty MCP tool group',
    run: async ({ args, api }: CommandInput): Promise<CommandResult<McpToolGroup>> => {
      const data = await api.call<McpToolGroup>('POST', MCP_TOOL_GROUPS_PATH, {
        name: required(args[0], 'a name for the MCP tool group'),
      });
      return { data, text: `Created the MCP tool group "${data.name}".` };
    },
  },
  'mcp-tool-groups allow': {
    args: [['<group>', 'MCP tool group name or ID']],
    options: ['mcp', 'tool', 'future-tools'],
    details: 'Give at least one --mcp. Separate several MCPs with commas. Use --tool with a single MCP.',
    help: 'Set the tools of these MCPs and keep the other MCPs in the MCP tool group',
    run: async (input: CommandInput): Promise<CommandResult<McpToolGroup>> => {
      const group = await findGroup(input);
      const next = await resolveCliAccessInput(input);
      const changed = new Set(next.map(({ mcpId }) => mcpId));
      const access = [...group.access.filter(({ mcpId }) => !changed.has(mcpId)), ...next];

      return saveAccess(input, group, access, ({ name }) => `Changed the MCP tool group "${name}".`);
    },
  },
  'mcp-tool-groups disallow': {
    args: [['<group>', 'MCP tool group name or ID']],
    options: ['mcp'],
    details: 'Give at least one --mcp. Separate several MCPs with commas.',
    help: 'Take these MCPs out of the MCP tool group',
    run: async (input: CommandInput): Promise<CommandResult<McpToolGroup>> => {
      if (!input.options.mcp?.length) {
        throw cliErrors.mcpOptionRequired();
      }
      const group = await findGroup(input);
      const mcps = await listMcps(input);
      const removed = input.options.mcp.map((ref) => findOne(mcps, 'MCP', ref));
      for (const mcp of removed) {
        if (!group.access.some(({ mcpId }) => mcpId === mcp.id)) {
          throw cliErrors.mcpNotInGroup(mcp.name, group.name);
        }
      }
      const access = group.access.filter(({ mcpId }) => !removed.some(({ id }) => id === mcpId));

      return saveAccess(
        input,
        group,
        access,
        ({ name }) => `Removed ${removed.map((mcp) => mcp.name).join(', ')} from the MCP tool group "${name}".`,
      );
    },
  },
  'mcp-tool-groups assign': {
    args: [['<group>', 'MCP tool group name or ID']],
    options: ['user', 'key'],
    details: 'Give exactly one of --user or --key.',
    help: 'Give the MCP tool group to a user or an API key',
    run: (input: CommandInput): Promise<CommandResult<User | ApiKeyResponse>> => changeMembership(input, true),
  },
  'mcp-tool-groups unassign': {
    args: [['<group>', 'MCP tool group name or ID']],
    options: ['user', 'key'],
    details: 'Give exactly one of --user or --key.',
    help: 'Take the MCP tool group away from a user or an API key',
    run: (input: CommandInput): Promise<CommandResult<User | ApiKeyResponse>> => changeMembership(input, false),
  },
  'mcp-tool-groups remove': {
    args: [['<group>', 'MCP tool group name or ID']],
    help: 'Delete the MCP tool group and show who loses this access',
    run: async (input: CommandInput): Promise<CommandResult<McpToolGroupDetails>> => {
      const group = await findGroup(input);
      const members = await groupMembers(input, group);
      await input.api.call('DELETE', `${MCP_TOOL_GROUPS_PATH}/${group.id}`);

      const affected = members.clients.length ? 'users, API keys and clients' : 'users and API keys';
      return {
        data: { group, ...members },
        text: `Removed the MCP tool group "${group.name}". These ${affected} lose the access that came from this group:\n${memberLines(members)}`,
      };
    },
  },
};
