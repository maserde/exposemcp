import type { HubPaths } from '@exposemcp/hub/paths.ts';
import { terminalText } from '@exposemcp/shared';
import { cliErrors } from './cli-errors.ts';
import type { OwnerApi } from './owner-api.ts';

export { terminalText };

export interface CommandResult<Data> {
  data: Data;
  text: string;
  warnings?: string[];
}

export interface CommandStatus {
  status: string;
}

/** The options that commands can have. They are the same in every command. */
export const OPTIONS = {
  replace: { description: 'Replace existing files' },
  request: { value: 'id', description: 'Request ID' },
  client: { value: 'client', description: 'Client name or ID' },
  result: { value: 'result', description: 'Filter by success, failed, denied, or cancelled' },
  since: { value: 'time', description: 'Start at a period, UTC date, or ISO time' },
  until: { value: 'time', description: 'End before a period, UTC date, or ISO time' },
  limit: { value: 'number', description: 'Maximum number of results' },
  mcp: { value: 'mcp', multiple: true, description: 'MCP name or ID' },
  'mcp-tool-group': { value: 'group', multiple: true, description: 'MCP tool group name or ID (repeatable)' },
  user: { value: 'email', description: 'Listed user email' },
  role: { value: 'role', description: 'Custom role name or ID' },
  none: { description: 'Remove the custom role' },
  name: { value: 'name', description: 'New role name' },
  action: { value: 'action', multiple: true, description: 'Role action (repeatable)' },
  key: { value: 'key', description: 'API key name or ID' },
  tool: { value: 'name', multiple: true, description: 'Tool name (repeatable)' },
  'future-tools': { description: 'Allow tools added to the MCP later' },
  'remember-app': { description: 'Remember apps that register again each time' },
  days: { value: 'number', description: 'API key lifetime in days' },
  hostname: { value: 'name', description: 'Public hostname for this MCP' },
  email: { value: 'email', description: 'Google account email of the owner' },
  url: { value: 'address', description: 'Service URL' },
  command: { value: 'program', description: 'Program to run on the Relay' },
  arg: { value: 'value', multiple: true, description: 'Program argument, including dash values (repeatable)' },
  env: { value: 'NAME=value', multiple: true, description: 'Program environment variable (repeatable)' },
  'remove-env': { value: 'NAME', multiple: true, description: 'Environment variable to remove (repeatable)' },
  relay: { value: 'relay', description: 'Relay name or ID' },
  type: { value: 'transport', description: 'URL transport: http or sse' },
  header: { value: 'Name:value', multiple: true, description: 'HTTP header (repeatable)' },
  secret: { value: 'NAME', multiple: true, description: 'Name of a referenced secret to rotate (repeatable)' },
  'remove-header': { value: 'name', multiple: true, description: 'HTTP header to remove (repeatable)' },
  'client-id': { value: 'id', description: 'WorkOS client ID' },
  'authkit-url': { value: 'address', description: 'WorkOS AuthKit URL' },
  username: { value: 'name', description: 'Loki username' },
  tenant: { value: 'id', description: 'Loki tenant ID' },
} as const;

export type CommandOption = keyof typeof OPTIONS;

type Values = {
  [Name in keyof typeof OPTIONS]?:
    | ((typeof OPTIONS)[Name] extends { multiple: true }
        ? string[]
        : (typeof OPTIONS)[Name] extends { value: string }
          ? string
          : boolean)
    | undefined;
} & { json?: boolean };

export interface CommandInput {
  /** The words after the command, such as the name of an MCP. */
  args: string[];
  options: Values;
  api: OwnerApi;
  paths: HubPaths;
}

export interface Command {
  args?: readonly (readonly [syntax: string, description: string])[];
  options?: readonly CommandOption[];
  help: string;
  summary?: string;
  details?: string;
  /** Returns the result as data for `--json`, and as text for people. */
  run: (input: CommandInput) => Promise<CommandResult<unknown>>;
}

/** Formats terminal-safe tab-separated rows, using a dash for null cells and a fallback for no rows. */
export function table(rows: (string | number | null)[][], empty: string): string {
  return rows.map((row) => row.map((cell) => terminalText(String(cell ?? '-'))).join('\t')).join('\n') || empty;
}

/** Returns a non-empty argument or throws an error naming the missing argument. */
export function required(value: string | undefined, name: string): string {
  if (!value) {
    throw cliErrors.requiredArgument(name);
  }
  return value;
}

/** Finds an item by its name or ID. Two items can have the same name, and then only the ID is clear. */
export function findOne<Item extends { id: string; name: string }>(
  items: Item[],
  kind: string,
  ref: string | undefined,
): Item {
  const wanted = required(ref, `the name of the ${kind}`);
  const matches = items.filter(({ id, name }) => id === wanted || name === wanted);
  if (matches.length === 0) {
    throw cliErrors.namedItemNotFound(kind, terminalText(wanted));
  }
  if (matches.length > 1) {
    throw cliErrors.ambiguousItemName(
      terminalText(wanted),
      matches.map(({ id }) => ({ id: terminalText(id) })),
    );
  }
  return matches[0]!;
}
