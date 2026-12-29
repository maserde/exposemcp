#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { DATA_DIR, hubPaths } from '@exposemcp/hub/paths.ts';
import { fileSystemModes, findLogsByRequestId, type LogEntry } from '@exposemcp/shared';
import { activityCommands } from './activity-commands.ts';
import { backupCommands } from './backup-commands.ts';
import { cliErrors, unusedOption } from './cli-errors.ts';
import type { CommandInput, CommandResult } from './command.ts';
import { type Command, type CommandOption, OPTIONS, required, terminalText } from './command.ts';
import { credentialCommands } from './credential-commands.ts';
import { mcpCommands } from './mcp-commands.ts';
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
  ...activityCommands,
  logs: {
    input: { maxArgs: 0, options: ['request'] },
    usage: '--request <id>',
    help: 'Show all log lines of one request in the Hub. For the other side, run "npx @exposemcp/relay logs" on the machine of the Relay',
    run: async ({ options, paths }: CommandInput): Promise<CommandResult<LogEntry[]>> => {
      const data = await findLogsByRequestId(paths.logs, required(options.request, '--request with the ID'));
      return { data, text: data.map(formatLogEntry).join('\n') || 'There are no log lines for this request.' };
    },
  },
};

// "access group" is the old name of "MCP tool group" (BE-90).
const legacyGroupCommand = 'access-groups';
const legacyGroupOption = 'access-group';

/** Parses command options and explains the unambiguous syntax for dash-prefixed arguments. */
function parseCommandArguments(): ReturnType<
  typeof parseArgs<{ allowPositionals: true; options: typeof OPTIONS; tokens: true }>
> {
  try {
    const { positionals, values, tokens } = parseArgs({
      allowPositionals: true,
      options: { ...OPTIONS, [legacyGroupOption]: OPTIONS['mcp-tool-group'] },
      tokens: true,
    });
    if (positionals[0] === legacyGroupCommand) {
      positionals[0] = 'mcp-tool-groups';
    }
    const groups = tokens.flatMap((token) =>
      token.kind === 'option' && (token.name === legacyGroupOption || token.name === 'mcp-tool-group')
        ? [token.value]
        : [],
    );
    if (groups.length) {
      values['mcp-tool-group'] = groups;
    }
    delete values[legacyGroupOption];
    return {
      positionals,
      values,
      tokens: tokens.map((token) =>
        token.kind === 'option' && token.name === legacyGroupOption
          ? { ...token, name: 'mcp-tool-group' as const }
          : token,
      ),
    };
  } catch (error) {
    const isInvalidValue =
      error instanceof Error && 'code' in error && error.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE';
    if (isInvalidValue && error.message.includes("'--arg'")) {
      throw cliErrors.ambiguousMcpArgument();
    }
    throw error;
  }
}

/** Dispatches a validated CLI command and prints its text or JSON output. */
async function run(): Promise<void> {
  const { positionals, values, tokens } = parseCommandArguments();
  const words = commands[positionals[0] ?? ''] ? 1 : 2;
  const action = positionals.slice(0, words).join(' ');
  const command = commands[action];
  if (!command || values.help) {
    console.log(help());
    process.exitCode = positionals.length > 0 && !values.help && action !== 'help' ? 1 : 0;
    return;
  }
  const args = positionals.slice(words);
  const { maxArgs, options } = command.input;
  const allowed = typeof options === 'function' ? options(args) : options;
  const seen = new Set<CommandOption>();
  for (const token of tokens) {
    if (token.kind !== 'option') {
      continue;
    }
    const { name } = token;
    if (name === 'json' || name === 'help') {
      continue;
    }
    if (!allowed.includes(name)) {
      throw unusedOption(action, name);
    }
    if (seen.has(name) && !('multiple' in OPTIONS[name])) {
      throw cliErrors.duplicateOption(name);
    }
    seen.add(name);
  }
  if (args.length > maxArgs) {
    throw cliErrors.unexpectedArgument(terminalText(args[maxArgs]!));
  }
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

/** Builds CLI help from the registered commands and their usage text. */
function help(): string {
  const lines = Object.entries(commands).map(
    ([name, { usage, help: text }]) => `${`  hub ${name} ${usage}`.trimEnd()}\n      ${text}`,
  );
  return `Usage: hub <command>\n\n${lines.join('\n')}\n\nAdd --json to get the result as JSON.\nThe old names ${legacyGroupCommand} and --${legacyGroupOption} mean mcp-tool-groups and --mcp-tool-group.`;
}

/** Formats a log line for the terminal, omitting the request ID already used to select the line. */
function formatLogEntry({ time, level, service, event, message, requestId: _requestId, ...details }: LogEntry): string {
  return [
    time,
    level,
    service,
    event,
    message,
    ...Object.entries(details).map(
      ([name, value]) => `${name}=${typeof value === 'object' ? JSON.stringify(value) : value}`,
    ),
  ]
    .map((part) => terminalText(String(part ?? '')))
    .join('  ');
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
