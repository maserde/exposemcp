#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { findLogsByRequestId, type LogEntry } from '@exposemcp/shared';
import { DATA_DIR, hubPaths } from '../paths.ts';
import { accessGroupCommands } from './access-group-commands.ts';
import { activityCommands } from './activity-commands.ts';
import { backupCommands } from './backup-commands.ts';
import { type Command, OPTIONS, required, terminalText } from './command.ts';
import { credentialCommands } from './credential-commands.ts';
import { mcpCommands } from './mcp-commands.ts';
import { OwnerApi } from './owner-api.ts';
import { relayCommands } from './relay-commands.ts';
import { setupCommands } from './setup-commands.ts';
import { userCommands } from './user-commands.ts';

const commands: Record<string, Command> = {
  ...setupCommands,
  ...backupCommands,
  ...relayCommands,
  ...mcpCommands,
  ...credentialCommands,
  ...userCommands,
  ...accessGroupCommands,
  ...activityCommands,
  logs: {
    usage: '--request <id>',
    help: 'Show all log lines of one request in the Hub. For the other side, run "npx @exposemcp/relay logs" on the machine of the Relay',
    run: async ({ options, paths }) => {
      const data = await findLogsByRequestId(paths.logs, required(options.request, '--request with the ID'));
      return { data, text: data.map(formatLogEntry).join('\n') || 'There are no log lines for this request.' };
    },
  },
};

async function run(): Promise<void> {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: OPTIONS });
  if (values.replace && !(positionals[0] === 'backup' && positionals[1] === 'restore')) {
    throw new Error("Unknown option '--replace'");
  }
  const words = commands[positionals[0] ?? ''] ? 1 : 2;
  const action = positionals.slice(0, words).join(' ');
  const command = commands[action];
  if (!command || values.help) {
    console.log(help());
    process.exitCode = positionals.length > 0 && !values.help && action !== 'help' ? 1 : 0;
    return;
  }
  if (values['access-group'] && action !== 'users allow' && action !== 'keys create') {
    throw new Error("Unknown option '--access-group' for this command");
  }
  if (
    (values.user !== undefined || values.key !== undefined) &&
    action !== 'access-groups assign' &&
    action !== 'access-groups unassign' &&
    action !== 'activity list'
  ) {
    throw new Error('Use --user or --key only with access-groups assign or unassign, or with activity list.');
  }
  if (
    action !== 'activity list' &&
    (['client', 'result', 'since', 'until', 'limit'] as const).some((name) => values[name] !== undefined)
  ) {
    throw new Error('Use --client, --result, --since, --until or --limit only with activity list.');
  }
  // Files that a command creates contain keys and logs, so only the owner may read them.
  process.umask(0o077);
  const paths = hubPaths(DATA_DIR);
  const { data, text } = await command.run({
    args: positionals.slice(words),
    options: values,
    api: new OwnerApi(paths.ownerSocket),
    paths,
  });
  console.log(values.json ? JSON.stringify(data, null, 2) : text);
}

function help(): string {
  const lines = Object.entries(commands).map(
    ([name, { usage, help: text }]) => `${`  hub ${name} ${usage}`.trimEnd()}\n      ${text}`,
  );
  return `Usage: hub <command>\n\n${lines.join('\n')}\n\nAdd --json to get the result as JSON.`;
}

/** Shows the most important fields first, and then every other field of the log line. */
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
