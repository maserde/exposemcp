import type { McpConfigurationResponse, McpResponse, ToolResponse } from '@exposemcp/hub/modules/mcps/mcp-schemas.ts';
import { MCP_CONFIGURATION_SEGMENT, MCPS_PATH, TOOLS_PATH } from '@exposemcp/hub/modules/mcps/mcps-constants.ts';
import type { RelayResponse } from '@exposemcp/hub/modules/relays/relay-schemas.ts';
import {
  type EncryptedSecret,
  encryptMcpSecret,
  environmentNameSchema,
  type ManagedEntry,
  type ManagedUrlEntry,
  mcpEntrySecretNames,
  mcpSecretAddress,
  readSecrets,
} from '@exposemcp/shared';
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

export type Mcp = McpResponse;
export type Tool = ToolResponse;

/** Fetches all reported MCP records through the paginated owner API. */
export const listMcps = ({ api }: CommandInput): Promise<Mcp[]> => api.list<Mcp>(MCPS_PATH);
/** Resolves the first CLI argument as an MCP name or ID. */
const findMcp = async (input: CommandInput): Promise<Mcp> => findOne(await listMcps(input), 'MCP', input.args[0]);

/** Updates the selected MCP and formats the result from the returned record. */
async function updateMcp(
  input: CommandInput,
  change: object,
  describe: (mcp: Mcp) => string,
): Promise<CommandResult<Mcp>> {
  const { id } = await findMcp(input);
  const data = await input.api.call<Mcp>('PATCH', `${MCPS_PATH}/${id}`, change);
  return { data, text: describe(data) };
}

/** Returns the owner API address of the configuration of this MCP. */
function configurationPath(id: string): string {
  return `${MCPS_PATH}/${id}${MCP_CONFIGURATION_SEGMENT}`;
}

/** Validates the optional command-line transport without coercion. */
function transport(type: string | undefined, fallback: ManagedUrlEntry['type']): ManagedUrlEntry['type'] {
  if (type === undefined) {
    return fallback;
  }
  if (type !== 'http' && type !== 'sse') {
    throw cliErrors.invalidMcpTransport();
  }
  return type;
}

/** Applies requested header removal and replacement independent of name casing. */
function editHeaders(
  options: CommandInput['options'],
  current?: Record<string, string>,
): Record<string, string> | undefined {
  if (!current && !options.header?.length) {
    return undefined;
  }
  const headers = new Map(Object.entries(current ?? {}).map(([name, value]) => [name.toLowerCase(), { name, value }]));
  for (const name of options['remove-header'] ?? []) {
    headers.delete(name.toLowerCase());
  }
  for (const line of options.header ?? []) {
    const split = line.indexOf(':');
    if (split <= 0) {
      throw cliErrors.invalidMcpHeader();
    }
    const name = line.slice(0, split).trim();
    headers.set(name.toLowerCase(), { name, value: line.slice(split + 1).trim() });
  }
  return Object.fromEntries([...headers.values()].map(({ name, value }) => [name, value]));
}

/** Displays available configuration values or only the names in a local entry. */
function describeConfiguration(data: McpConfigurationResponse): string {
  const { transport, hidden, configuration, headerNames, envNames } = data;
  const heading = `Transport: ${terminalText(transport ?? 'unknown')}`;
  if (hidden) {
    return [
      heading,
      transport === 'stdio' || transport === null
        ? 'Command, arguments and variable values are hidden because the entry was written on the Relay.'
        : 'Address and header values are hidden because the entry was written on the Relay.',
      ...(transport === 'stdio'
        ? [`Environment: ${(envNames ?? []).map(terminalText).join(', ')}`]
        : [`Headers: ${headerNames.map(terminalText).join(', ')}`]),
    ].join('\n');
  }
  const names = data.secretNames?.length ? [`Secrets: ${data.secretNames.map(terminalText).join(', ')}`] : [];
  if ('command' in configuration) {
    return [
      heading,
      `Command: ${terminalText(configuration.command)}`,
      ...(configuration.args ?? []).map((value, index) => `Argument ${index + 1}: ${terminalText(value)}`),
      ...Object.entries(configuration.env ?? {}).map(([name, value]) => `${terminalText(name)}=${terminalText(value)}`),
      ...names,
    ].join('\n');
  }
  return [
    heading,
    `Address: ${terminalText(configuration.url)}`,
    ...names,
    ...Object.entries(configuration.headers ?? {}).map(
      ([name, value]) => `${terminalText(name)}: ${terminalText(value)}`,
    ),
  ].join('\n');
}

const commandWarning = 'This program runs as the user of the Relay on its machine.';
const managedOptions = ['url', 'type', 'header', 'command', 'arg', 'env'] as const;
const commandExamples =
  " Examples: --command npx --arg=-y; --command uvx; --command docker --arg run. Use a reference for secrets, e.g. --env 'TOKEN=" +
  '$' +
  "{API_TOKEN}'.";

/** Applies variable edits without carrying settings across transport changes. */
function editEnvironment(
  options: CommandInput['options'],
  previous: Record<string, string> | undefined,
): Record<string, string> | undefined {
  const changesEnvironment = Boolean(options.env?.length || options['remove-env']?.length);
  if (!previous && !changesEnvironment) {
    return undefined;
  }
  const result = new Map(Object.entries(previous ?? {}));
  for (const name of options['remove-env'] ?? []) {
    if (!environmentNameSchema.safeParse(name).success) {
      throw cliErrors.invalidMcpEnvironment();
    }
    result.delete(name);
  }
  for (const assignment of options.env ?? []) {
    const split = assignment.indexOf('=');
    const name = assignment.slice(0, split);
    if (split <= 0 || !environmentNameSchema.safeParse(name).success) {
      throw cliErrors.invalidMcpEnvironment();
    }
    result.set(name, assignment.slice(split + 1));
  }
  return Object.fromEntries(result);
}

/** Tells if an option is given that belongs only to an address. */
function hasUrlOptions(options: CommandInput['options']): boolean {
  const hasHeaderOptions = Boolean(options.header?.length || options['remove-header']?.length);
  return options.url !== undefined || options.type !== undefined || hasHeaderOptions;
}

/** Tells if an option is given that belongs only to a command. */
function hasCommandOptions(options: CommandInput['options']): boolean {
  const hasEnvironmentOptions = Boolean(options.env?.length || options['remove-env']?.length);
  return options.command !== undefined || Boolean(options.arg?.length) || hasEnvironmentOptions;
}

/** Builds one transport configuration and refuses options belonging to the other transport. */
function configurationFromOptions(options: CommandInput['options'], previous?: McpConfigurationResponse): ManagedEntry {
  const old = previous?.configuration;
  const isExistingCommand = previous?.transport === 'stdio';
  const isNewCommand = !previous && hasCommandOptions(options);
  const usesCommand =
    options.command !== undefined || (options.url === undefined && (isExistingCommand || isNewCommand));
  const hasOptionsOfOtherKind = usesCommand ? hasUrlOptions(options) : hasCommandOptions(options);
  if (hasOptionsOfOtherKind) {
    throw cliErrors.mixedMcpTransports();
  }
  if (usesCommand) {
    const current = old && 'command' in old ? old : undefined;
    const program = options.command ?? current?.command;
    if (program === undefined) {
      throw cliErrors.hiddenMcpCommandRequired();
    }
    const args = options.arg ?? current?.args;
    const env = editEnvironment(options, current?.env);
    return { command: program, ...(args && { args }), ...(env && { env }) };
  }
  const current = old && 'url' in old ? old : undefined;
  const url = options.url ?? current?.url;
  if (url === undefined) {
    if (previous) {
      throw cliErrors.hiddenMcpAddressRequired();
    }
    return { url: required(url, '--url or --command'), type: 'http' };
  }
  const fallback = previous?.transport === 'sse' ? 'sse' : 'http';
  const headers = editHeaders(options, current?.headers);
  return { url, type: transport(options.type, fallback), ...(headers && { headers }) };
}

/** Prompts for missing or rotated names and encrypts before making a mutation request. */
async function encryptEntrySecrets(
  api: CommandInput['api'],
  relayId: string,
  mcp: string,
  entry: ManagedEntry,
  saved: string[],
  rotate: string[],
): Promise<EncryptedSecret[] | undefined> {
  const names = mcpEntrySecretNames(entry);
  if (rotate.some((name) => !names.includes(name))) {
    throw cliErrors.unknownMcpSecret();
  }
  const needed = names.filter((name) => !saved.includes(name) || rotate.includes(name));
  if (!needed.length) {
    return undefined;
  }
  const { encryptionKey } = await api.call<RelayResponse>('GET', `/api/v1/relays/${relayId}`);
  if (!encryptionKey) {
    throw cliErrors.relayEncryptionKeyRequired();
  }
  const values = await readSecrets(needed.map((name) => `Secret ${name}: `));
  return Promise.all(
    needed.map((name, index) => {
      const value = values[index];
      if (!value) {
        throw cliErrors.mcpSecretRequired();
      }
      return encryptMcpSecret(encryptionKey, { relayId, mcp, address: mcpSecretAddress(entry), name, value });
    }),
  );
}

export const mcpCommands: Record<string, Command> = {
  'mcps add': {
    input: { maxArgs: 1, options: ['relay', ...managedOptions] },
    usage:
      '<name> --relay <relay> (--url <address> [--type http|sse] [--header "Name: value"]... | --command <program> [--arg=<value>]... [--env "NAME=value"]...)',
    help: `On the Relay: Add a private MCP. Use --arg=-y for values that start with a dash.${commandExamples}`,
    run: async ({ api, args, options }): Promise<CommandResult<Mcp>> => {
      const name = required(args[0], 'the name of the MCP');
      const relay = required(options.relay, '--relay');
      const configuration = configurationFromOptions(options);
      if ('command' in configuration) {
        process.stderr.write(`${commandWarning}\n`);
      }
      const { id: relayId } = findOne(await api.list<RelayResponse>('/api/v1/relays'), 'Relay', relay);
      const secrets = await encryptEntrySecrets(api, relayId, name, configuration, [], []);
      const data = await api.call<Mcp>('POST', MCPS_PATH, { relayId, name, configuration, secrets });
      return { data, text: `Added "${data.name}". It is private. To expose it, run hub mcps expose ${data.id}.` };
    },
  },
  'mcps config': {
    input: { maxArgs: 1, options: [] },
    usage: '<mcp>',
    help: 'On the Relay: Show the MCP configuration',
    run: async (input): Promise<CommandResult<McpConfigurationResponse>> => {
      const { id } = await findMcp(input);
      const data = await input.api.call<McpConfigurationResponse>('GET', configurationPath(id));
      return { data, text: describeConfiguration(data) };
    },
  },
  'mcps edit': {
    input: { maxArgs: 1, options: [...managedOptions, 'remove-header', 'remove-env', 'secret'] },
    usage:
      '<mcp> [--url <address> | --command <program>] [--type http|sse] [--header "Name: value"]... [--remove-header <name>]... [--arg=<value>]... [--env "NAME=value"]... [--remove-env <NAME>]... [--secret <NAME>]...',
    help: `On the Relay: Edit an MCP. --arg replaces all arguments. Use --arg=-y for values that start with a dash.${commandExamples}`,
    run: async (input): Promise<CommandResult<McpConfigurationResponse>> => {
      const { options, api } = input;
      const changesEntry = hasUrlOptions(options) || hasCommandOptions(options);
      const changesSecret = Boolean(options.secret?.length);
      if (!changesEntry && !changesSecret) {
        throw cliErrors.mcpEditRequired();
      }
      const { id, name, exposed, relayId } = await findMcp(input);
      const path = configurationPath(id);
      const current = await api.call<McpConfigurationResponse>('GET', path);
      const configuration = configurationFromOptions(options, current);
      if ('command' in configuration) {
        process.stderr.write(`${commandWarning}\n`);
      }
      const saved =
        current.configuration && mcpSecretAddress(current.configuration) === mcpSecretAddress(configuration)
          ? (current.secretNames ?? [])
          : [];
      const secrets = await encryptEntrySecrets(api, relayId, name, configuration, saved, options.secret ?? []);
      const data = await api.call<McpConfigurationResponse>('PUT', path, {
        expectedRevision: current.revision,
        configuration,
        secrets,
      });
      const updated = exposed ? await api.call<Mcp>('GET', `${MCPS_PATH}/${id}`) : undefined;
      const oldHeaders = current.hidden
        ? 'url' in configuration
          ? ' The old headers were replaced.'
          : ' The old arguments and environment were replaced.'
        : '';
      const hidden =
        updated && !updated.exposed ? ` It is now private. To expose it again, run hub mcps expose ${id}.` : '';
      return { data, text: `Edited "${name}".${oldHeaders}${hidden}` };
    },
  },
  'mcps uninstall': {
    input: { maxArgs: 1, options: [] },
    usage: '<mcp>',
    help: 'On the Relay: Uninstall an MCP without forgetting it in the Hub',
    run: async (input): Promise<CommandResult<Mcp>> => {
      const { id, name } = await findMcp(input);
      const path = configurationPath(id);
      const { revision } = await input.api.call<McpConfigurationResponse>('GET', path);
      await input.api.call('DELETE', `${path}?${new URLSearchParams({ expectedRevision: revision })}`);
      const data = await input.api.call<Mcp>('GET', `${MCPS_PATH}/${id}`);
      return {
        data,
        text: `Uninstalled "${name}". The record stays in the Hub, hidden. To forget it, run hub mcps remove ${id}.`,
      };
    },
  },
  'mcps list': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Show the MCPs of all Relays',
    run: async (input: CommandInput): Promise<CommandResult<Mcp[]>> => {
      const data = await listMcps(input);
      const rows = data.map(({ id, name, status, exposed, url }) => [name, status, exposed ? url : 'hidden', id]);
      return { data, text: table(rows, 'No Relay has reported an MCP yet.') };
    },
  },
  'mcps expose': {
    input: { maxArgs: 1, options: ['hostname'] },
    usage: '<mcp> [--hostname <name>]',
    help: 'Make an MCP reachable for approved clients',
    run: (input: CommandInput): Promise<CommandResult<Mcp>> => {
      const { hostname } = input.options;
      return updateMcp(
        input,
        { exposed: true, ...(hostname && { hostname }) },
        ({ name, url }) => `Exposed "${name}" at ${url}`,
      );
    },
  },
  'mcps hide': {
    input: { maxArgs: 1, options: [] },
    usage: '<mcp>',
    help: 'Make an MCP unreachable. Its address and the access of clients stay saved, but clients may have to log in again',
    run: (input: CommandInput): Promise<CommandResult<Mcp>> =>
      updateMcp(input, { exposed: false }, ({ name }) => `"${name}" is no longer reachable.`),
  },
  'mcps log-inputs': {
    input: { maxArgs: 2, options: [] },
    usage: '<mcp> on|off',
    help: 'Write the inputs of tool calls to the audit log, or stop it',
    run: (input: CommandInput): Promise<CommandResult<Mcp>> => {
      const state = input.args[1];
      if (state !== 'on' && state !== 'off') {
        throw cliErrors.mcpExposureActionRequired();
      }
      return updateMcp(input, { logInputs: state === 'on' }, ({ name }) =>
        state === 'off'
          ? `The inputs of "${name}" are no longer logged.`
          : `The inputs of "${name}" are logged now.\nWarning: with Loki, everyone who can read its logs can read the inputs, for example SQL queries and commands. Hiding of secrets is not perfect.`,
      );
    },
  },
  'mcps remove': {
    input: { maxArgs: 1, options: [] },
    usage: '<mcp>',
    help: 'In the Hub: Forget an MCP that its Relay no longer offers, with all access to it',
    run: async (input: CommandInput): Promise<CommandResult<Mcp>> => {
      const data = await findMcp(input);
      await input.api.call('DELETE', `${MCPS_PATH}/${data.id}`);
      return { data, text: `Removed the MCP "${data.name}".` };
    },
  },
  'tools list': {
    input: { maxArgs: 1, options: [] },
    usage: '<mcp>',
    help: 'Show the tools of an MCP',
    run: async (input: CommandInput): Promise<CommandResult<Tool[]>> => {
      const data = await input.api.list<Tool>(`${MCPS_PATH}/${(await findMcp(input)).id}/tools`);
      return {
        data,
        text: table(
          data.map(({ name, review }) => [name, review]),
          'This MCP has no tools yet.',
        ),
      };
    },
  },
  'tools pending': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Show new and changed tools that nobody has looked at yet',
    run: async (input: CommandInput): Promise<CommandResult<Tool[]>> => {
      const names = new Map((await listMcps(input)).map(({ id, name }) => [id, name]));
      const data = (await input.api.list<Tool>(TOOLS_PATH)).filter(({ review }) => review !== 'reviewed');
      const rows = data.map(({ mcpId, name, review }) => [names.get(mcpId) ?? mcpId, name, review]);
      return { data, text: table(rows, 'There is nothing to review.') };
    },
  },
  'tools review': {
    input: { maxArgs: 1, options: ['tool'] },
    usage: '<mcp> [--tool <name>]...',
    help: 'Mark new and changed tools as reviewed. It does not give access to them',
    run: async (input: CommandInput): Promise<CommandResult<Tool[]>> => {
      const tools = await input.api.list<Tool>(`${MCPS_PATH}/${(await findMcp(input)).id}/tools`);
      const wanted = input.options.tool?.map((name) => findOne(tools, 'tool', name)) ?? tools;
      const data: Tool[] = [];
      for (const { id } of wanted.filter(({ review }) => review !== 'reviewed')) {
        data.push(await input.api.call<Tool>('PATCH', `${TOOLS_PATH}/${id}`, { review: 'reviewed' }));
      }
      return { data, text: `Marked ${data.length} tools as reviewed.` };
    },
  },
};
