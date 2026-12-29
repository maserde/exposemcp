import { AUTO_APPROVAL_PATH } from '@exposemcp/hub/modules/auto-approval/auto-approval-constants.ts';
import type { AutoApprovalResponse } from '@exposemcp/hub/modules/auto-approval/auto-approval-schemas.ts';
import { isClientDisconnected } from '@exposemcp/hub/modules/credentials/client-connection.ts';
import type {
  ApiKeyResponse,
  ClientResponse,
  CreatedApiKeyResponse,
} from '@exposemcp/hub/modules/credentials/credential-schemas.ts';
import { API_KEYS_PATH, CLIENTS_PATH } from '@exposemcp/hub/modules/credentials/credentials-constants.ts';
import { TOOLS_PATH } from '@exposemcp/hub/modules/mcps/mcps-constants.ts';
import { DAY_MS } from '@exposemcp/shared';
import { groupLabels, listGroups, readGroupIds, requireAccessChoice, resolveCliAccessInput } from './access-options.ts';
import { ACCESS_OPTIONS, MAX_API_KEY_DAYS } from './cli-constants.ts';
import { cliErrors } from './cli-errors.ts';
import {
  type Command,
  type CommandInput,
  type CommandResult,
  findOne,
  required,
  table,
  terminalText,
} from './command.ts';
import { listMcps, type Tool } from './mcp-commands.ts';

interface ApiKeyListMetadata {
  listedUserId?: never;
}

export type Credential = (ApiKeyResponse & ApiKeyListMetadata) | ClientResponse;

/** An app can choose any name, so the MCP, user and addresses must be visible too (BE-09). */
async function clientTable(input: CommandInput, clients: ClientResponse[], empty: string): Promise<string> {
  const names = new Map((await listMcps(input)).map(({ id, name }) => [id, name]));
  const withTools = new Set((await input.api.list<Tool>(TOOLS_PATH)).map(({ mcpId }) => mcpId));
  const rows = clients.map(
    ({
      id,
      name,
      status,
      userEmail,
      redirectUris,
      requestedMcpId,
      access,
      createdAt,
      listedUserId,
      lastUsedAt,
      disconnectedAt,
    }) => {
      const wanted =
        status === 'pending'
          ? [{ mcpId: requestedMcpId ?? '', hasTools: withTools.has(requestedMcpId ?? '') }]
          : access.map(({ mcpId, includeFutureTools, toolIds }) => ({
              mcpId,
              hasTools: includeFutureTools || toolIds.length > 0,
            }));
      /** Formats an MCP name with a no-tools marker or a fallback for a removed MCP. */
      const label = (mcpId: string, hasTools: boolean): string => {
        const mcp = names.get(mcpId);
        return mcp ? `${mcp}${hasTools ? '' : ' (no tools)'}` : 'removed MCP';
      };
      const mcps = wanted.map(({ mcpId, hasTools }) => label(mcpId, hasTools)).join(',') || 'no MCP';
      return [
        name,
        isClientDisconnected({ disconnectedAt, lastUsedAt }) ? `${status} (disconnected)` : status,
        mcps,
        userEmail,
        createdAt,
        redirectUris.join(' ') || 'unknown address',
        id,
        listedUserId ? 'follows the user' : '-',
        lastUsedAt ?? 'never used',
      ] as const;
    },
  );
  return table(
    ['Name', 'Status', 'MCPs', 'Email', 'Created at', 'Redirect addresses', 'ID', 'Access', 'Last used'],
    rows,
    empty,
  );
}

/** Both kinds of credentials have the same commands to change and remove them. */
function commonCommands(subject: string, path: string, kind: string): Record<string, Command> {
  /** Resolves a credential by name or ID within the command's credential collection. */
  const find = async (input: CommandInput): Promise<Credential> =>
    findOne(await input.api.list<Credential>(path), kind, input.args[0]);
  /** Sends a credential change and returns the updated record with the caller's display text. */
  const update = async (
    input: CommandInput,
    { id }: Credential,
    change: object,
    text: string,
  ): Promise<CommandResult<Credential>> => ({
    data: await input.api.call<Credential>('PATCH', `${path}/${id}`, change),
    text,
  });
  return {
    [`${subject} access`]: {
      args: [['<name>', `Name or ID of the ${kind}`]],
      options: ['mcp', 'tool', 'future-tools'],
      details: 'Give at least one --mcp. Repeat --mcp for multiple MCPs. Use --tool with a single MCP.',
      help:
        subject === 'keys'
          ? 'Replace direct access for this API key and keep its MCP tool groups'
          : `Replace what this ${kind} can use`,
      run: async (input: CommandInput): Promise<CommandResult<Credential>> => {
        const credential = await find(input);
        if (credential.listedUserId) {
          throw cliErrors.clientFollowsUser();
        }
        const access = await resolveCliAccessInput(input);
        return update(input, credential, { access }, `Changed the access of "${terminalText(credential.name)}".`);
      },
    },
    [`${subject} revoke`]: {
      args: [['<name>', `Name or ID of the ${kind}`]],
      help: `Block this ${kind} at once`,
      run: async (input: CommandInput): Promise<CommandResult<Credential>> => {
        const credential = await find(input);
        return update(input, credential, { status: 'revoked' }, `"${terminalText(credential.name)}" is blocked now.`);
      },
    },
    [`${subject} remove`]: {
      args: [['<name>', `Name or ID of the ${kind}`]],
      help: `Delete this ${kind}`,
      run: async (input: CommandInput): Promise<CommandResult<Credential>> => {
        const data = await find(input);
        await input.api.call('DELETE', `${path}/${data.id}`);
        return { data, text: `Removed "${terminalText(data.name)}".` };
      },
    },
  };
}

export const credentialCommands: Record<string, Command> = {
  'keys list': {
    help: 'Show the API keys',
    run: async (input: CommandInput): Promise<CommandResult<ApiKeyResponse[]>> => {
      const data = await input.api.list<ApiKeyResponse>(API_KEYS_PATH);
      const groups = data.some((key) => key.mcpToolGroupIds?.length) ? await listGroups(input) : [];
      const rows = data.map(
        (key) =>
          [
            key.name,
            key.status,
            `••••${key.keyHint}`,
            `until ${key.expiresAt}`,
            key.id,
            groupLabels(groups, key.mcpToolGroupIds ?? []) || 'no MCP tool group',
            key.lastUsedAt ?? 'never used',
          ] as const,
      );
      return {
        data,
        text: table(
          ['Name', 'Status', 'Key hint', 'Expires at', 'ID', 'MCP tool groups', 'Last used'],
          rows,
          'There are no API keys yet.',
        ),
      };
    },
  },
  'keys create': {
    args: [['<name>', 'Name of the new API key']],
    options: ['days', 'mcp-tool-group', 'mcp', 'tool', 'future-tools'],
    details: 'Give --days and at least one --mcp or --mcp-tool-group. Repeat --mcp for multiple MCPs.',
    help: 'Create an API key for a script. It is shown only once',
    run: async (input: CommandInput): Promise<CommandResult<CreatedApiKeyResponse>> => {
      const name = required(input.args[0], 'a name for the API key');
      const days = Number(required(input.options.days, 'how long the key works, for example --days 90'));
      if (!Number.isInteger(days) || days < 1 || days > MAX_API_KEY_DAYS) {
        throw cliErrors.invalidKeyDays();
      }
      const expiresAt = new Date(Date.now() + days * DAY_MS).toISOString();
      requireAccessChoice(input);
      const body = {
        name,
        expiresAt,
        access: input.options.mcp ? await resolveCliAccessInput(input) : undefined,
        mcpToolGroupIds: input.options['mcp-tool-group'] ? await readGroupIds(input) : undefined,
      };
      const data = await input.api.call<CreatedApiKeyResponse>('POST', API_KEYS_PATH, body);
      return { data, text: `API key "${name}", valid until ${expiresAt}. It is shown only now:\n${data.key}` };
    },
  },
  ...commonCommands('keys', API_KEYS_PATH, 'API key'),
  'clients list': {
    help: 'Show the client apps that asked for access, with the MCP, user, time and redirect addresses',
    run: async (input: CommandInput): Promise<CommandResult<ClientResponse[]>> => {
      const data = await input.api.list<ClientResponse>(CLIENTS_PATH);
      return { data, text: await clientTable(input, data, 'No client app has asked for access yet.') };
    },
  },
  'clients auto-approve': {
    args: [['[state]', 'Set auto-approval on or off, or omit to show the current state']],
    options: ['mcp'],
    details: 'When turning auto-approval on, repeat --mcp for multiple MCPs.',
    help: 'Give apps that you log in to access at once, until you turn it off. Without --mcp, this works for every exposed MCP. Without on or off, it shows the current state',
    run: async (input: CommandInput): Promise<CommandResult<AutoApprovalResponse>> => {
      const [state] = input.args;
      if (state !== undefined && state !== 'on' && state !== 'off') {
        throw cliErrors.invalidAutoApprovalAction();
      }
      if (input.options.mcp && state !== 'on') {
        throw cliErrors.autoApprovalMcpNeedsOn();
      }
      if (state === 'off') {
        await input.api.call('DELETE', AUTO_APPROVAL_PATH);
      }
      const known = await listMcps(input);
      const mcpIds = input.options.mcp?.map((ref) => findOne(known, 'MCP', ref).id) ?? null;
      const data =
        state === 'on'
          ? await input.api.call<AutoApprovalResponse>('PUT', AUTO_APPROVAL_PATH, { mcpIds })
          : await input.api.call<AutoApprovalResponse>('GET', AUTO_APPROVAL_PATH);
      if (!data.enabled) {
        return { data, text: 'Auto-approval is off. New apps wait for your approval. Apps with access keep it.' };
      }
      const names = data.mcpIds?.map((id) => known.find((mcp) => mcp.id === id)?.name ?? 'removed MCP').join(', ');
      const text = `Auto-approval is on for ${names ?? 'every exposed MCP, also those that you expose later'}.
Every new app that you log in to with the account of the owner gets access at once. Apps that already wait must connect again.
Check the apps with "hub clients list", and block one with "hub clients revoke <id>".`;
      return { data, text };
    },
  },
  'clients approve': {
    args: [['<id>', 'Client ID or name from clients list']],
    options: ['mcp', 'tool', 'future-tools', 'remember-app'],
    details: 'Repeat --mcp to approve access to multiple MCPs. Use --tool with a single MCP.',
    help: 'Approve a client app. Check its user and address first, because it chose its name itself. Without --mcp, it gets the MCP it asked for. Use --remember-app for apps that register again each time, such as Gemini',
    run: async (input: CommandInput): Promise<CommandResult<ClientResponse>> => {
      const clients = await input.api.list<ClientResponse>(CLIENTS_PATH);
      const client = findOne(clients, 'client', input.args[0]);
      if (client.listedUserId && ACCESS_OPTIONS.some((option) => input.options[option] !== undefined)) {
        throw cliErrors.clientFollowsUser();
      }
      const access = client.listedUserId ? undefined : await resolveCliAccessInput(input, client.requestedMcpId);
      const data = await input.api.call<ClientResponse>('PATCH', `${CLIENTS_PATH}/${client.id}`, {
        status: 'active',
        rememberApp: input.options['remember-app'] ?? false,
        access,
      });
      return {
        data,
        text: `Approved "${terminalText(client.name)}" for ${terminalText(String(client.userEmail))}.${client.listedUserId ? ' This client uses the access of the user.' : ''}`,
      };
    },
  },
  ...commonCommands('clients', CLIENTS_PATH, 'client'),
};
