import type { ClientResponse } from '@exposemcp/hub/modules/credentials/credential-schemas.ts';
import { CLIENTS_PATH } from '@exposemcp/hub/modules/credentials/credentials-constants.ts';
import { TOOLS_PATH } from '@exposemcp/hub/modules/mcps/mcps-constants.ts';
import type {
  CreateUserResponse,
  InvitationDelivery,
  ReplacedAccessResponse,
  UserResponse,
  UserToolResponse,
} from '@exposemcp/hub/modules/users/user-schemas.ts';
import { USER_INVITATIONS_SEGMENT, USERS_PATH } from '@exposemcp/hub/modules/users/users-constants.ts';
import type { McpToolGroup } from './access-options.ts';
import { groupLabels, listGroups, readGroupIds, requireAccessChoice, resolveCliAccessInput } from './access-options.ts';
import { cliErrors } from './cli-errors.ts';
import type { CommandResult } from './command.ts';
import { type Command, type CommandInput, findOne, required, table, terminalText } from './command.ts';
import { listMcps, type Tool } from './mcp-commands.ts';
import { findRole, listRoles, roleLabel } from './role-commands.ts';

interface UpdatedUserResponse extends UserResponse {
  replacedAccess?: never;
  invitation?: never;
}

interface UserDetails {
  user: User;
  mcpToolGroups: McpToolGroup[];
  clients: ClientResponse[];
  tools: UserToolResponse[];
}

const REMOVED_MCP = 'removed MCP';
const NO_LABELS = 'none';
const DIRECT_LABEL = 'direct';

export type User = UserResponse;

/** Resolves a listed user by ID or case-insensitive email. */
async function findUser({ api, args }: CommandInput): Promise<User> {
  const users = await api.list<User>(USERS_PATH);
  const { user } = findOne(
    users.map((item) => ({ id: item.id, name: item.email, user: item })),
    'user',
    args[0]?.toLowerCase(),
  );
  return user;
}

/** Describes tool access lost by existing clients, returning no warning when nothing was replaced. */
async function replacedWarning(input: CommandInput, lost: ReplacedAccessResponse): Promise<string> {
  if (!lost.length) {
    return '';
  }
  const [clients, mcps, tools] = await Promise.all([
    input.api.list<ClientResponse>(CLIENTS_PATH),
    listMcps(input),
    input.api.list<Tool>(TOOLS_PATH),
  ]);
  return `\n${lost
    .map(({ clientId: credentialId, mcpId, toolIds }) => {
      const client = clients.find(({ id }) => id === credentialId)?.name ?? 'removed client';
      const mcp = mcps.find(({ id }) => id === mcpId)?.name ?? REMOVED_MCP;
      const names = toolIds.map((toolId) => tools.find(({ id }) => id === toolId)?.name ?? 'removed tool');
      return `Warning: client "${terminalText(client)}" lost tools on MCP "${terminalText(mcp)}": ${names.map(terminalText).join(', ')}.`;
    })
    .join('\n')}`;
}

/** Formats invitation delivery for a newly listed user without treating a delivery failure as a save failure. */
function invitationText(email: string, invitation: CreateUserResponse['invitation'] | undefined): string {
  if (!invitation) {
    return '';
  }

  if (invitation.status === 'link_only') {
    return `\nNo email was sent. Share this login link: ${terminalText(invitation.loginUrl)}`;
  }

  if (invitation.status === 'sent') {
    return '\nInvitation sent.';
  }

  return `\nInvitation not sent: ${terminalText(invitation.reason)}\nTo try again: hub users invite ${terminalText(email)}`;
}

export const userCommands: Record<string, Command> = {
  'users list': {
    help: 'Show users with their direct MCPs, MCP tool groups and custom roles',
    run: async (input: CommandInput): Promise<CommandResult<User[]>> => {
      const data = await input.api.list<User>(USERS_PATH);
      const names = new Map((await listMcps(input)).map(({ id, name }) => [id, name]));
      const groups = data.some((user) => user.mcpToolGroupIds.length) ? await listGroups(input) : [];
      const roles = data.some(({ roleId }) => roleId !== null) ? await listRoles(input) : [];
      const roleNames = new Map(roles.map(({ id, name }) => [id, name]));
      const rows = data.map(
        ({ id, email, mcpIds, createdAt, mcpToolGroupIds, roleId }) =>
          [
            email,
            mcpIds.map((mcpId) => names.get(mcpId) ?? REMOVED_MCP).join(',') ||
              (mcpToolGroupIds.length ? 'no direct MCP' : 'no MCP'),
            createdAt,
            id,
            groupLabels(groups, mcpToolGroupIds) || 'no MCP tool group',
            roleLabel(roleNames, roleId),
          ] as const,
      );
      return {
        data,
        text: table(
          ['Email', 'Direct MCPs', 'Created at', 'ID', 'MCP tool groups', 'Role'],
          rows,
          'There are no users on the list yet.',
        ),
      };
    },
  },
  'users role': {
    args: [['<email>', 'Listed user email']],
    options: ['role', 'none'],
    details: 'Give exactly one of --role or --none.',
    help: 'Assign or remove a listed user’s custom role',
    run: async (input): Promise<CommandResult<User>> => {
      const { role, none } = input.options;
      const assignsRole = role !== undefined;
      if (assignsRole === Boolean(none)) {
        throw cliErrors.roleOrNoneRequired();
      }
      const user = await findUser(input);
      const assigned =
        role === undefined ? null : await findRole(input, required(role, '--role with a role name or ID'));
      const data = await input.api.call<User>('PUT', `${USERS_PATH}/${encodeURIComponent(user.id)}/role`, {
        roleId: assigned?.id ?? null,
      });
      return {
        data,
        text: assigned
          ? `${terminalText(data.email)} now has the role "${terminalText(assigned.name)}".`
          : `${terminalText(data.email)} now has no custom role.`,
      };
    },
  },
  'users allow': {
    args: [['<email>', 'Email of the person to allow']],
    options: ['mcp-tool-group', 'mcp', 'tool', 'future-tools'],
    help: 'Invite a new user or update access',
    details:
      '--mcp replaces all direct access and keeps the groups. --mcp-tool-group adds groups and keeps direct access.\n' +
      'Repeat --mcp to allow multiple MCPs.',
    run: async (input: CommandInput): Promise<CommandResult<UpdatedUserResponse | CreateUserResponse>> => {
      const email = required(input.args[0], 'the email of the person').toLowerCase();
      requireAccessChoice(input);
      const current = (await input.api.list<User>(USERS_PATH)).find((user) => user.email === email);
      const access = input.options.mcp ? await resolveCliAccessInput(input) : undefined;
      const mcpToolGroupIds = input.options['mcp-tool-group']
        ? [...new Set([...(current?.mcpToolGroupIds ?? []), ...(await readGroupIds(input))])]
        : undefined;
      const change = { access, mcpToolGroupIds };
      const data = current
        ? await input.api.call<UpdatedUserResponse>('PATCH', `${USERS_PATH}/${current.id}`, change)
        : await input.api.call<CreateUserResponse>('POST', USERS_PATH, { email, ...change });
      const mcps = data.mcpIds.length ? await listMcps(input) : [];
      const groups = data.mcpToolGroupIds.length ? await listGroups(input) : [];
      const direct = data.mcpIds.map((id) => mcps.find((mcp) => mcp.id === id)?.name ?? REMOVED_MCP);
      return {
        data,
        text: `All clients of ${email} can use now:\nDirect MCPs: ${direct.join(', ') || NO_LABELS}.\nMCP tool groups: ${groupLabels(groups, data.mcpToolGroupIds) || NO_LABELS}.\nClients that already wait must connect again. Blocked clients stay blocked.${invitationText(email, data.invitation)}${await replacedWarning(input, data.replacedAccess ?? [])}`,
      };
    },
  },
  'users invite': {
    args: [['<email>', 'Listed user email']],
    help: 'Invite a listed user who has not connected their login account',
    run: async (input: CommandInput): Promise<CommandResult<InvitationDelivery>> => {
      const user = await findUser(input);

      const data = await input.api.call<InvitationDelivery>(
        'POST',
        `${USERS_PATH}/${user.id}/${USER_INVITATIONS_SEGMENT}`,
      );

      if (data.status === 'link_only') {
        return { data, text: invitationText(user.email, data).trim() };
      }

      return { data, text: `Invitation sent to ${terminalText(user.email)}.` };
    },
  },
  'users show': {
    args: [['<email>', 'Listed user email']],
    help: 'Show a user, their clients, and where each tool grant comes from',
    run: async (input: CommandInput): Promise<CommandResult<UserDetails>> => {
      const user = await findUser(input);
      const [groups, mcps, allClients, tools, roles] = await Promise.all([
        listGroups(input),
        listMcps(input),
        input.api.list<ClientResponse>(CLIENTS_PATH),
        input.api.list<UserToolResponse>(`${USERS_PATH}/${user.id}/tools`),
        user.roleId === null ? [] : listRoles(input),
      ]);
      const membership = new Set(user.mcpToolGroupIds);
      const mcpToolGroups = groups.filter(({ id }) => membership.has(id));
      // Reversing the input keeps the first match for each ID, as the former searches did.
      const groupNames = new Map(groups.toReversed().map(({ id, name }) => [id, name]));
      const mcpNames = new Map(mcps.toReversed().map(({ id, name }) => [id, name]));
      /** Resolves an MCP label, including references to removed MCPs. */
      const mcpName = (id: string): string => mcpNames.get(id) ?? REMOVED_MCP;
      /** Resolves a group label, including references to removed groups. */
      const groupName = (id: string): string => groupNames.get(id) ?? 'removed MCP tool group';
      const linkedAccounts = new Set(
        allClients.filter(({ listedUserId }) => listedUserId === user.id).map(({ userId }) => userId),
      );
      const clients = allClients.filter(({ listedUserId, userEmail, userId }) =>
        listedUserId
          ? listedUserId === user.id
          : (userId !== null && linkedAccounts.has(userId)) || userEmail?.toLowerCase() === user.email,
      );
      const future = [
        { label: DIRECT_LABEL, access: user.access },
        ...mcpToolGroups.map(({ name, access }) => ({ label: `group ${name}`, access })),
      ].flatMap(({ label, access }) =>
        access
          .filter(({ includeFutureTools }) => includeFutureTools)
          .map(({ mcpId }) => [mcpName(mcpId), label] as const),
      );
      const toolRows = tools.map(
        ({ name, mcpId, sources }) =>
          [
            mcpName(mcpId),
            name,
            sources
              .map((source) => (source.type === 'direct' ? DIRECT_LABEL : `group ${groupName(source.mcpToolGroupId)}`))
              .join(', '),
          ] as const,
      );
      return {
        data: { user, mcpToolGroups, clients, tools },
        text: [
          `User: ${terminalText(user.email)}`,
          `Name: ${terminalText(user.name ?? 'not available')}`,
          `Role: ${roleLabel(new Map(roles.map(({ id, name }) => [id, name])), user.roleId)}`,
          `MCP tool groups: ${user.mcpToolGroupIds.map(groupName).join(', ') || NO_LABELS}`,
          `Clients:\n${table(
            ['Name', 'Status', 'ID'],
            clients.map(({ name, status, id }) => [name, status, id]),
            'No clients.',
          )}`,
          `Tools (MCP, tool, source):\n${table(['MCP', 'Tool', 'Source'], toolRows, 'No tools.')}`,
          `Future tools (MCP, source):\n${table(['MCP', 'Source'], future, 'None.')}`,
        ].join('\n'),
      };
    },
  },
  'users remove': {
    args: [['<email>', 'Listed user email']],
    help: 'Remove this person and block all their clients at once, also clients that you approved yourself',
    run: async (input: CommandInput): Promise<CommandResult<User>> => {
      const data = await findUser(input);
      await input.api.call('DELETE', `${USERS_PATH}/${data.id}`);
      return { data, text: `Removed ${data.email}. All their clients are blocked now.` };
    },
  },
};
