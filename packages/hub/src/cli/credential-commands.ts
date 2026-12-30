import type { CliAccessInput } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import { AUTO_APPROVAL_PATH } from '@exposemcp/hub/modules/auto-approval/auto-approval-constants.ts';
import type { AutoApprovalResponse } from '@exposemcp/hub/modules/auto-approval/auto-approval-schemas.ts';
import { isClientDisconnected } from '@exposemcp/hub/modules/credentials/client-connection.ts';
import type {
  ApiKeyResponse,
  ClientResponse,
  CreatedApiKeyResponse,
} from '@exposemcp/hub/modules/credentials/credential-schemas.ts';
import { API_KEYS_PATH, CLIENTS_PATH } from '@exposemcp/hub/modules/credentials/credentials-constants.ts';
import { DAY_MS } from '@exposemcp/shared';
import { groupLabels, listGroups, readGroupIds, requireAccessChoice, resolveCliAccessInput } from './access-options.ts';
import { ACCESS_OPTIONS, AUTO_APPROVAL_EXPLANATION, MAX_API_KEY_DAYS } from './cli-constants.ts';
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
import { listMcps } from './mcp-commands.ts';

interface ApiKeyListMetadata {
  listedUserId?: never;
}

export type Credential = (ApiKeyResponse & ApiKeyListMetadata) | ClientResponse;

/** An app can choose any name, so the MCP, user and addresses must be visible too (BE-09). */
async function clientTable(input: CommandInput, clients: ClientResponse[], empty: string): Promise<string> {
  const names = new Map((await listMcps(input)).map(({ id, name }) => [id, name]));
  const groups = clients.some((client) => client.mcpToolGroupIds?.length) ? await listGroups(input) : [];

  const rows = clients.map((client) => {
    const { id, name, status, userEmail, redirectUris, access, createdAt, listedUserId, lastUsedAt, disconnectedAt } =
      client;

    const labels = access.map(({ mcpId, includeFutureTools, toolIds }) => {
      const mcp = names.get(mcpId);
      if (!mcp) {
        return 'removed MCP';
      }

      return includeFutureTools || toolIds.length ? mcp : `${mcp} (no tools)`;
    });

    return [
      name,
      isClientDisconnected({ disconnectedAt, lastUsedAt }) ? `${status} (disconnected)` : status,
      labels.join(',') || 'no MCP',
      userEmail,
      createdAt,
      redirectUris.join(' ') || 'unknown address',
      id,
      listedUserId ? 'follows the user' : groupLabels(groups, client.mcpToolGroupIds ?? []) || '-',
      lastUsedAt ?? 'never used',
    ] as const;
  });

  return table(
    ['Name', 'Status', 'MCPs', 'Email', 'Created at', 'Redirect addresses', 'ID', 'MCP tool groups', 'Last used'],
    rows,
    empty,
  );
}

interface ClientAccessChange {
  access?: CliAccessInput[];
  mcpToolGroupIds?: string[];
}

const clientAccessOptions = [...ACCESS_OPTIONS, 'mcp-tool-group'] as const;
const replacementHelp =
  'Repeat --mcp or --mcp-tool-group. This replaces all access and removes every omitted MCP and group. Use --tool with one MCP.';

/** Sends both lists so omitted direct grants and memberships are removed together. */
async function replacementAccess(input: CommandInput): Promise<Required<ClientAccessChange>> {
  requireAccessChoice(input);

  return {
    access: input.options.mcp ? await resolveCliAccessInput(input) : [],
    mcpToolGroupIds: input.options['mcp-tool-group'] ? await readGroupIds(input) : [],
  };
}

/** Keeps saved grants on unblock unless access options explicitly replace them. */
async function accessToUnblock(input: CommandInput, client: ClientResponse): Promise<ClientAccessChange> {
  const hasAccessOption = clientAccessOptions.some((option) => input.options[option] !== undefined);
  if (client.listedUserId && hasAccessOption) {
    throw cliErrors.clientFollowsUser();
  }

  if (hasAccessOption) {
    return replacementAccess(input);
  }

  if (client.listedUserId || client.access.length || client.mcpToolGroupIds?.length) {
    return {};
  }

  return { access: await resolveCliAccessInput(input, client.requestedMcpId) };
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
      options: subject === 'keys' ? ACCESS_OPTIONS : clientAccessOptions,
      details:
        subject === 'keys'
          ? 'Give at least one --mcp. Repeat --mcp for multiple MCPs. Use --tool with a single MCP.'
          : `Give at least one --mcp or --mcp-tool-group. ${replacementHelp}`,
      help:
        subject === 'keys'
          ? 'Replace direct access for this API key and keep its MCP tool groups'
          : `Replace what this ${kind} can use`,
      run: async (input: CommandInput): Promise<CommandResult<Credential>> => {
        const credential = await find(input);
        if (credential.listedUserId) {
          throw cliErrors.clientFollowsUser();
        }

        const change =
          subject === 'keys' ? { access: await resolveCliAccessInput(input) } : await replacementAccess(input);
        return update(input, credential, change, `Changed the access of "${terminalText(credential.name)}".`);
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
    help: 'Show the client apps, with the MCP, user, time and redirect addresses',
    run: async (input: CommandInput): Promise<CommandResult<ClientResponse[]>> => {
      const data = await input.api.list<ClientResponse>(CLIENTS_PATH);
      return { data, text: await clientTable(input, data, 'No client app has connected yet.') };
    },
  },
  'clients auto-approve': {
    args: [['[state]', 'Only "on" works. "off" is refused, because auto-approval cannot be turned off']],
    options: ['mcp'],
    details: `${AUTO_APPROVAL_EXPLANATION}\n--mcp is refused too, because auto-approval cannot be limited to some MCPs.`,
    help: 'Show that clients of the owner connect without approval. This command changes nothing',
    run: async (input: CommandInput): Promise<CommandResult<AutoApprovalResponse>> => {
      const [state] = input.args;
      if (state !== undefined && state !== 'on' && state !== 'off') {
        throw cliErrors.invalidAutoApprovalAction();
      }

      // The wanted limit is not applied, so the exit code must not say that it worked.
      if (state === 'off' || input.options.mcp) {
        throw cliErrors.autoApprovalCannotChange();
      }

      const data = await input.api.call<AutoApprovalResponse>('GET', AUTO_APPROVAL_PATH);

      return { data, text: `Auto-approval is always on.\n${AUTO_APPROVAL_EXPLANATION}` };
    },
  },
  'clients approve': {
    args: [['<id>', 'Client ID or name from clients list']],
    options: [...clientAccessOptions, 'remember-app'],
    details: `Without access options, saved MCPs and groups are kept. ${replacementHelp}`,
    help: 'Unblock a client app. Check its user and address first, because it chose its name itself. Without access options, a client with saved access keeps it, and a client without saved access gets the MCP it asked for',
    run: async (input: CommandInput): Promise<CommandResult<ClientResponse>> => {
      const clients = await input.api.list<ClientResponse>(CLIENTS_PATH);
      const client = findOne(clients, 'client', input.args[0]);
      const access = await accessToUnblock(input, client);

      const data = await input.api.call<ClientResponse>('PATCH', `${CLIENTS_PATH}/${client.id}`, {
        status: 'active',
        ...access,
      });

      return {
        data,
        text: `Unblocked "${terminalText(client.name)}" for ${terminalText(String(client.userEmail))}.${client.listedUserId ? ' This client uses the access of the user.' : ''}`,
      };
    },
  },
  ...commonCommands('clients', CLIENTS_PATH, 'client'),
};
