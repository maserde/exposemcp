import { stripVTControlCharacters } from 'node:util';
import type { HubPaths } from '@exposemcp/hub/paths.ts';
import { cliErrors } from './cli-errors.ts';
import type { OwnerApi } from './owner-api.ts';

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
  json: { type: 'boolean' },
  replace: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  request: { type: 'string' },
  client: { type: 'string' },
  result: { type: 'string' },
  since: { type: 'string' },
  until: { type: 'string' },
  limit: { type: 'string' },
  mcp: { type: 'string', multiple: true },
  'mcp-tool-group': { type: 'string', multiple: true },
  user: { type: 'string' },
  role: { type: 'string' },
  none: { type: 'boolean' },
  name: { type: 'string' },
  action: { type: 'string', multiple: true },
  key: { type: 'string' },
  tool: { type: 'string', multiple: true },
  'future-tools': { type: 'boolean' },
  'remember-app': { type: 'boolean' },
  days: { type: 'string' },
  hostname: { type: 'string' },
  email: { type: 'string' },
  url: { type: 'string' },
  command: { type: 'string' },
  arg: { type: 'string', multiple: true },
  env: { type: 'string', multiple: true },
  'remove-env': { type: 'string', multiple: true },
  relay: { type: 'string' },
  type: { type: 'string' },
  header: { type: 'string', multiple: true },
  secret: { type: 'string', multiple: true },
  'remove-header': { type: 'string', multiple: true },
  'client-id': { type: 'string' },
  'authkit-url': { type: 'string' },
  username: { type: 'string' },
  tenant: { type: 'string' },
} as const;

export type CommandOption = keyof typeof OPTIONS;

type Values = {
  [Name in keyof typeof OPTIONS]?:
    | ((typeof OPTIONS)[Name] extends { multiple: true }
        ? string[]
        : (typeof OPTIONS)[Name]['type'] extends 'boolean'
          ? boolean
          : string)
    | undefined;
};

export interface CommandInput {
  /** The words after the command, such as the name of an MCP. */
  args: string[];
  options: Values;
  api: OwnerApi;
  paths: HubPaths;
}

export interface Command {
  usage: string;
  input: {
    maxArgs: number;
    options: CommandOption[] | ((args: string[]) => CommandOption[]);
  };
  help: string;
  /** Returns the result as data for `--json`, and as text for people. */
  run: (input: CommandInput) => Promise<CommandResult<unknown>>;
}

/** Prevents untrusted text from changing terminal state or breaking onto another row. */
export function terminalText(value: string): string {
  return stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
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
