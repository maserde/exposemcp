import { ACCESS_GROUPS_PATH } from '@exposemcp/hub/modules/access-groups/access-groups-constants.ts';
import type { ApiKeyResponse } from '@exposemcp/hub/modules/credentials/credential-schemas.ts';
import { API_KEYS_PATH } from '@exposemcp/hub/modules/credentials/credentials-constants.ts';
import { TOOLS_PATH } from '@exposemcp/hub/modules/mcps/mcps-constants.ts';
import { USERS_PATH } from '@exposemcp/hub/modules/users/users-constants.ts';
import { ACCESS_USAGE, type AccessGroup, listGroups, resolveCliAccessInput } from './access-options.ts';
import { cliErrors } from './cli-errors.ts';
import type { CommandResult } from './command.ts';
import { type Command, type CommandInput, findOne, required, table } from './command.ts';
import { listMcps, type Tool } from './mcp-commands.ts';
import type { User } from './user-commands.ts';

interface GroupMembers {
  users: User[];
  apiKeys: ApiKeyResponse[];
}

interface AccessGroupDetails extends GroupMembers {
  group: AccessGroup;
}

/** Resolves an access group by name or ID and fetches its current details. */
async function findGroup(input: CommandInput): Promise<AccessGroup> {
  const ref = required(input.args[0], 'the name of the access group');
  const { id } = findOne(await listGroups(input), 'access group', ref);
  return input.api.call<AccessGroup>('GET', `${ACCESS_GROUPS_PATH}/${id}`);
}

/** Finds the listed users and API keys that belong to the access group. */
async function groupMembers(input: CommandInput, { id }: AccessGroup): Promise<GroupMembers> {
  const [users, keys] = await Promise.all([
    input.api.list<User>(USERS_PATH),
    input.api.list<ApiKeyResponse>(API_KEYS_PATH),
  ]);
  return {
    users: users.filter((user) => user.accessGroupIds.includes(id)),
    apiKeys: keys.filter((key) => key.accessGroupIds?.includes(id)),
  };
}

/** Formats listed user emails and API key names, showing `none` for an empty membership list. */
function memberLines({ users, apiKeys }: GroupMembers): string {
  return `Users: ${users.map(({ email }) => email).join(', ') || 'none'}\nAPI keys: ${apiKeys.map(({ name }) => name).join(', ') || 'none'}`;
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
  const before = target.accessGroupIds ?? [];
  const itemPath = `${path}/${target.id}`;
  const data =
    assign === before.includes(group.id)
      ? await input.api.call<User | ApiKeyResponse>('GET', itemPath)
      : await input.api.call<User | ApiKeyResponse>('PATCH', itemPath, {
          expectedAccessGroupIds: before,
          accessGroupIds: assign ? [...before, group.id] : before.filter((id) => id !== group.id),
        });
  const label = user === undefined ? `API key "${target.name}"` : `user ${target.name}`;
  return {
    data,
    text: assign
      ? `${label} is in the access group "${group.name}".`
      : `${label} is not in the access group "${group.name}".`,
  };
}

export const accessGroupCommands: Record<string, Command> = {
  'access-groups list': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Show the MCPs, user count and API key count for each access group',
    run: async (input: CommandInput): Promise<CommandResult<AccessGroup[]>> => {
      const [data, mcps] = await Promise.all([listGroups(input), listMcps(input)]);
      const rows = data.map(({ name, access, userCount, apiKeyCount, id }) => [
        name,
        access.map(({ mcpId }) => mcps.find((mcp) => mcp.id === mcpId)?.name ?? 'removed MCP').join(', ') || 'no MCP',
        `${userCount} ${userCount === 1 ? 'user' : 'users'}`,
        `${apiKeyCount} API ${apiKeyCount === 1 ? 'key' : 'keys'}`,
        id,
      ]);
      return { data, text: table(rows, 'There are no access groups yet.') };
    },
  },
  'access-groups show': {
    input: { maxArgs: 1, options: [] },
    usage: '<group>',
    help: 'Show the MCPs, tools, users and API keys of an access group',
    run: async (input: CommandInput): Promise<CommandResult<AccessGroupDetails>> => {
      const group = await findGroup(input);
      const [members, mcps, tools] = await Promise.all([
        groupMembers(input, group),
        listMcps(input),
        input.api.list<Tool>(TOOLS_PATH),
      ]);
      const rows = group.access.map(({ mcpId, toolIds, includeFutureTools }) => [
        mcps.find(({ id }) => id === mcpId)?.name ?? 'removed MCP',
        toolIds.map((id) => tools.find((tool) => tool.id === id)?.name ?? 'removed tool').join(', ') || 'no tools',
        `future tools: ${includeFutureTools ? 'yes' : 'no'}`,
      ]);
      return {
        data: { group, ...members },
        text: `Access group "${group.name}"\nMCPs:\n${table(rows, 'No MCP.')}\n${memberLines(members)}`,
      };
    },
  },
  'access-groups create': {
    input: { maxArgs: 1, options: [] },
    usage: '<name>',
    help: 'Create an empty access group',
    run: async ({ args, api }: CommandInput): Promise<CommandResult<AccessGroup>> => {
      const data = await api.call<AccessGroup>('POST', ACCESS_GROUPS_PATH, {
        name: required(args[0], 'a name for the access group'),
      });
      return { data, text: `Created the access group "${data.name}".` };
    },
  },
  'access-groups allow': {
    input: { maxArgs: 1, options: ['mcp', 'tool', 'future-tools'] },
    usage: `<group> ${ACCESS_USAGE}`,
    help: 'Set the tools of these MCPs and keep the other MCPs in the access group',
    run: async (input: CommandInput): Promise<CommandResult<AccessGroup>> => {
      const group = await findGroup(input);
      const next = await resolveCliAccessInput(input);
      const changed = new Set(next.map(({ mcpId }) => mcpId));
      const access = [...group.access.filter(({ mcpId }) => !changed.has(mcpId)), ...next];
      const data = await input.api.call<AccessGroup>('PATCH', `${ACCESS_GROUPS_PATH}/${group.id}`, {
        access,
        expectedAccess: group.access,
      });
      return { data, text: `Changed the access group "${data.name}".` };
    },
  },
  'access-groups disallow': {
    input: { maxArgs: 1, options: ['mcp'] },
    usage: '<group> --mcp <mcp>...',
    help: 'Take these MCPs out of the access group',
    run: async (input: CommandInput): Promise<CommandResult<AccessGroup>> => {
      const group = await findGroup(input);
      if (!input.options.mcp?.length) {
        throw cliErrors.mcpOptionRequired();
      }
      const mcps = await listMcps(input);
      const removed = input.options.mcp.map((ref) => findOne(mcps, 'MCP', ref));
      for (const mcp of removed) {
        if (!group.access.some(({ mcpId }) => mcpId === mcp.id)) {
          throw cliErrors.mcpNotInGroup(mcp.name, group.name);
        }
      }
      const access = group.access.filter(({ mcpId }) => !removed.some(({ id }) => id === mcpId));
      const data = await input.api.call<AccessGroup>('PATCH', `${ACCESS_GROUPS_PATH}/${group.id}`, {
        access,
        expectedAccess: group.access,
      });
      return {
        data,
        text: `Removed ${removed.map(({ name }) => name).join(', ')} from the access group "${data.name}".`,
      };
    },
  },
  'access-groups assign': {
    input: { maxArgs: 1, options: ['user', 'key'] },
    usage: '<group> (--user <email> | --key <key>)',
    help: 'Give the access group to a user or an API key',
    run: (input: CommandInput): Promise<CommandResult<User | ApiKeyResponse>> => changeMembership(input, true),
  },
  'access-groups unassign': {
    input: { maxArgs: 1, options: ['user', 'key'] },
    usage: '<group> (--user <email> | --key <key>)',
    help: 'Take the access group away from a user or an API key',
    run: (input: CommandInput): Promise<CommandResult<User | ApiKeyResponse>> => changeMembership(input, false),
  },
  'access-groups remove': {
    input: { maxArgs: 1, options: [] },
    usage: '<group>',
    help: 'Delete the access group and show who loses this access',
    run: async (input: CommandInput): Promise<CommandResult<AccessGroupDetails>> => {
      const group = await findGroup(input);
      const members = await groupMembers(input, group);
      await input.api.call('DELETE', `${ACCESS_GROUPS_PATH}/${group.id}`);
      return {
        data: { group, ...members },
        text: `Removed the access group "${group.name}". These users and API keys lose the access that came from this group:\n${memberLines(members)}`,
      };
    },
  },
};
