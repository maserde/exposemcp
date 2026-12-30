import { DATA_DIR, hubPaths } from '@exposemcp/hub/paths.ts';
import {
  addCliJsonOption,
  addSingleFlag,
  commaSeparatedOptionValue,
  createCliProgram,
  fileSystemModes,
  findLogsByRequestId,
  formatLogEntry,
  type LogEntry,
  repeatedOptionValue,
  singleOptionValue,
} from '@exposemcp/shared';
import { type Command as CommanderCommand, Help } from 'commander';
import { activityCommands } from './activity-commands.ts';
import { backupCommands } from './backup-commands.ts';
import type { CommandInput, CommandResult } from './command.ts';
import { type Command, type CommandOption, OPTIONS, required } from './command.ts';
import { credentialCommands } from './credential-commands.ts';
import { mcpCommands } from './mcp-commands.ts';
import { mcpGroupLinkCommands } from './mcp-group-link-commands.ts';
import { mcpToolGroupCommands } from './mcp-tool-group-commands.ts';
import { OwnerApi } from './owner-api.ts';
import { relayCommands } from './relay-commands.ts';
import { roleCommands } from './role-commands.ts';
import { setupCommands } from './setup-commands.ts';
import { userCommands } from './user-commands.ts';

const commands: Record<string, Command> = {
  ...setupCommands,
  ...backupCommands,
  ...relayCommands,
  ...mcpCommands,
  ...credentialCommands,
  ...userCommands,
  ...roleCommands,
  ...mcpToolGroupCommands,
  ...mcpGroupLinkCommands,
  ...activityCommands,
  logs: {
    options: ['request'],
    summary: 'Show log lines for a Hub request',
    help: 'Show all log lines of one request in the Hub. For the other side, run "npx @exposemcp/relay logs" on the machine of the Relay',
    run: async ({ options, paths }: CommandInput): Promise<CommandResult<LogEntry[]>> => {
      const data = await findLogsByRequestId(paths.logs, required(options.request, '--request with the ID'));
      return { data, text: data.map(formatLogEntry).join('\n') || 'There are no log lines for this request.' };
    },
  },
};

const groupDescriptions: Readonly<Record<string, string>> = {
  'login-provider': 'Manage the login provider while the Hub is stopped',
  encryption: 'Manage the Hub encryption key',
  integrations: 'Manage integration settings',
  'integrations set': 'Test and save settings for one integration',
  addresses: 'Manage public addresses',
  backup: 'Export or restore a Hub backup',
  relays: 'Manage Relays and pairing',
  identity: 'Manage the Hub identity key',
  mcps: 'Manage MCPs and their configuration',
  tools: 'List and review MCP tools',
  keys: 'Manage API keys and their access',
  clients: 'Manage client apps and their access',
  users: 'Manage listed users, roles and access',
  roles: 'Manage custom roles and see available actions',
  'mcp-tool-groups': 'Manage MCP tool groups and assignments',
  'mcp-tool-groups link': 'Turn the public link of an MCP tool group on or off',
  activity: 'Show MCP tool activity',
};

// "access group" is the old name of "MCP tool group" (BE-90).
const legacyGroup = { command: 'access-groups', flag: '--access-group' } as const;

type ValueListParser = (value: string, previous: string[] | undefined) => string[];

/** Returns the parser of an option that can be given more than once, with commas when its declaration allows them. */
function valueListParser(name: CommandOption): ValueListParser {
  const flag = `--${name}`;

  if ('commaSeparated' in OPTIONS[name]) {
    return (value: string, previous: string[] | undefined): string[] =>
      commaSeparatedOptionValue(flag, value, previous);
  }

  // Only --arg takes values that start with a dash, such as "-y" for npx.
  return (value: string, previous: string[] | undefined): string[] =>
    repeatedOptionValue(flag, value, previous, name === 'arg');
}

/** Registers a declared option and returns the attribute Commander uses for it. */
function registerOption(command: CommanderCommand, name: CommandOption): string {
  const definition = OPTIONS[name];
  const flag = `--${name}`;
  if (!('value' in definition)) {
    const option = command.createOption(flag, definition.description);
    addSingleFlag(command, option);
    return option.attributeName();
  }
  const option = command.createOption(`${flag} <${definition.value}>`, definition.description);
  if ('multiple' in definition) {
    option.argParser(valueListParser(name));
  } else {
    option.argParser((value: string, previous: string | undefined) => singleOptionValue(flag, value, previous));
  }
  command.addOption(option);
  const key = option.attributeName();
  if (name === 'mcp-tool-group') {
    // "access group" is the old name of "MCP tool group" (BE-90). Update the same list as the canonical option.
    command.addOption(
      command
        .createOption(`${legacyGroup.flag} <${definition.value}>`, definition.description)
        .hideHelp()
        .argParser((value: string): string[] => {
          const values = commaSeparatedOptionValue(legacyGroup.flag, value, command.getOptionValue(key));
          command.setOptionValueWithSource(key, values, 'cli');
          return values;
        }),
    );
  }
  return key;
}

/** Runs a validated command and prints the existing text or JSON output. */
async function dispatch(command: Command, args: string[], values: CommandInput['options']): Promise<void> {
  // Files that a command creates contain keys and logs, so only the owner may read them.
  process.umask(fileSystemModes.ownerOnlyUmask);
  const paths = hubPaths(DATA_DIR);
  const {
    data,
    text,
    warnings = [],
  } = await command.run({
    args,
    options: values,
    api: new OwnerApi(paths.ownerSocket),
    paths,
  });
  if (values.json) {
    console.log(JSON.stringify(data, null, 2));
    for (const warning of warnings) {
      console.error(warning);
    }
  } else {
    console.log([text, ...warnings].join('\n'));
  }
}

/** Builds the Hub command tree from the declarations used for help and parsing. */
export function createHubProgram(): CommanderCommand {
  const program = createCliProgram('hub')
    .enablePositionalOptions()
    .configureHelp({
      // "access group" is the old name of "MCP tool group" (BE-90). Keep the alias out of command listings.
      subcommandTerm: (command: CommanderCommand): string =>
        Help.prototype.subcommandTerm(command).replace(`|${legacyGroup.command}`, ''),
    });
  // "access group" is the old name of "MCP tool group" (BE-90).
  program.addHelpText(
    'after',
    `\nThe old names ${legacyGroup.command} and ${legacyGroup.flag} mean mcp-tool-groups and --mcp-tool-group.`,
  );
  const parents = new Map<string, CommanderCommand>([['', program]]);
  for (const [path, description] of Object.entries(groupDescriptions)) {
    const split = path.lastIndexOf(' ');
    const parent = parents.get(split < 0 ? '' : path.slice(0, split))!;
    const group = parent.command(path.slice(split + 1)).description(description);
    if (path === 'mcp-tool-groups') {
      // "access group" is the old name of "MCP tool group" (BE-90).
      group.alias(legacyGroup.command);
    }
    parents.set(path, group);
  }
  for (const [path, definition] of Object.entries(commands)) {
    const split = path.lastIndexOf(' ');
    const parent = parents.get(split < 0 ? '' : path.slice(0, split))!;
    const command = parent.command(path.slice(split + 1)).description(definition.help);
    addCliJsonOption(command);
    if (definition.summary) {
      command.summary(definition.summary);
    }
    for (const [syntax, description] of definition.args ?? []) {
      command.argument(syntax, description);
    }
    if (definition.details) {
      command.addHelpText('after', `\n${definition.details}`);
    }
    const names = (definition.options ?? []).map((name) => [name, registerOption(command, name)] as const);
    command.action(async (): Promise<void> => {
      const values = Object.fromEntries(names.map(([name, key]) => [name, command.getOptionValue(key)]));
      await dispatch(definition, command.args, { ...values, json: command.optsWithGlobals().json === true });
    });
  }
  return program;
}
