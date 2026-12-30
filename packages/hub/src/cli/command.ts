import type { HubPaths } from '@exposemcp/hub/paths.ts';
import { terminalText } from '@exposemcp/shared';
import { DEFAULT_TERMINAL_COLUMNS } from './cli-constants.ts';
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

/**
 * The options that commands can have. They are the same in every command.
 *
 * An option with `multiple` is given again for each value. With `commaSeparated`, one value can also hold several
 * parts separated by commas. `--arg`, `--env` and `--header` do not use it, because a comma can be part of one value.
 */
export const OPTIONS = {
  replace: { description: 'Replace existing files' },
  request: { value: 'id', description: 'Request ID' },
  client: { value: 'client', description: 'Client name or ID' },
  result: { value: 'result', description: 'Filter by success, failed, denied, or cancelled' },
  since: { value: 'time', description: 'Start at a period, UTC date, or ISO time' },
  until: { value: 'time', description: 'End before a period, UTC date, or ISO time' },
  limit: { value: 'number', description: 'Maximum number of results' },
  mcp: {
    value: 'mcp',
    multiple: true,
    commaSeparated: true,
    description: 'MCP name or ID (separate several with commas)',
  },
  'mcp-tool-group': {
    value: 'group',
    multiple: true,
    commaSeparated: true,
    description: 'MCP tool group name or ID (separate several with commas)',
  },
  user: { value: 'email', description: 'Listed user email' },
  role: { value: 'role', description: 'Custom role name or ID' },
  none: { description: 'Remove the custom role' },
  name: { value: 'name', description: 'New role name' },
  action: {
    value: 'action',
    multiple: true,
    commaSeparated: true,
    description: 'Role action (separate several with commas)',
  },
  key: { value: 'key', description: 'API key name or ID' },
  tool: {
    value: 'name',
    multiple: true,
    commaSeparated: true,
    description: 'Tool name or ID (separate several with commas)',
  },
  'future-tools': { description: 'Allow tools added to the MCP later' },
  'remember-app': { description: 'No effect any more: the Hub remembers apps by itself' },
  days: { value: 'number', description: 'API key lifetime in days' },
  hostname: { value: 'name', description: 'Public hostname for this MCP' },
  slug: { value: 'slug', description: 'Name in the address of the link. Default: the group name' },
  label: { value: 'text', description: 'Readable text for people. An empty text removes the label' },
  prefix: {
    value: 'mcp=prefix',
    multiple: true,
    commaSeparated: true,
    description:
      'Prefix of the tool names of one MCP. An empty prefix uses the MCP name (separate several with commas)',
  },
  email: { value: 'email', description: 'Verified email of the Hub owner' },
  url: { value: 'address', description: 'Service URL' },
  command: { value: 'program', description: 'Program to run on the Relay' },
  arg: {
    value: 'value',
    multiple: true,
    description: 'Program argument, including dash values (repeat for each value)',
  },
  env: { value: 'NAME=value', multiple: true, description: 'Program environment variable (repeat for each value)' },
  'remove-env': {
    value: 'NAME',
    multiple: true,
    commaSeparated: true,
    description: 'Environment variable to remove (separate several with commas)',
  },
  relay: { value: 'relay', description: 'Relay name or ID' },
  type: { value: 'transport', description: 'URL transport: http or sse' },
  header: { value: 'Name:value', multiple: true, description: 'HTTP header (repeat for each value)' },
  secret: {
    value: 'NAME',
    multiple: true,
    commaSeparated: true,
    description: 'Name of a referenced secret to rotate (separate several with commas)',
  },
  'remove-header': {
    value: 'name',
    multiple: true,
    commaSeparated: true,
    description: 'HTTP header to remove (separate several with commas)',
  },
  'client-id': { value: 'id', description: 'Login provider client ID' },
  provider: { value: 'name', description: 'Login provider: workos, keycloak or oidc (setup defaults to workos)' },
  'issuer-url': { value: 'address', description: 'Exact OIDC issuer URL, including the realm path' },
  'invitation-url': { value: 'address', description: 'Optional invitation endpoint for oidc' },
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

type TableRow<Headers extends readonly string[]> = { readonly [Index in keyof Headers]: string | number | null };

interface TableOutput {
  isTTY?: boolean;
  columns?: number;
}

const TABLE_COLUMN_GAP = '  ';

/** Measures each column from its longest header or cell. */
function columnWidths(headers: string[], rows: string[][]): number[] {
  const widths = headers.map((header) => header.length);
  for (const row of rows) {
    for (const [index, cell] of row.entries()) {
      widths[index] = Math.max(widths[index]!, cell.length);
    }
  }
  return widths;
}

/** Aligns the heading and data columns without trailing padding. */
function alignedTable(headers: string[], rows: string[][], widths: number[]): string {
  return [headers, ...rows]
    .map((row) =>
      row
        .map((cell, index) => cell.padEnd(widths[index]!))
        .join(TABLE_COLUMN_GAP)
        .trimEnd(),
    )
    .join('\n');
}

/** Prints each item in its own block with aligned labels after the first cell. */
function itemBlocks(headers: readonly string[], rows: string[][]): string {
  const labels = headers.slice(1).map((header) => `${header}:`);
  const labelWidth = labels.reduce((width, label) => Math.max(width, label.length), 0);
  return rows
    .map(([first, ...rest]) =>
      [
        (first ?? '').trimEnd(),
        ...rest.map((cell, index) => `${TABLE_COLUMN_GAP}${labels[index]!.padEnd(labelWidth)} ${cell}`.trimEnd()),
      ].join('\n'),
    )
    .join('\n\n');
}

/** Prints tab-separated rows to pipes and selects an aligned table or item blocks for terminals. */
export function table<const Headers extends readonly string[]>(
  headers: Headers,
  rows: readonly NoInfer<TableRow<Headers>>[],
  empty: string,
  output: TableOutput = process.stdout,
): string {
  if (rows.length === 0) {
    return empty;
  }
  const cleanRows = rows.map((row) => row.map((cell) => terminalText(String(cell ?? '-'))));
  if (output.isTTY !== true) {
    return cleanRows.map((row) => row.join('\t')).join('\n') || empty;
  }
  const headings = headers.map((header) => header.toUpperCase());
  const widths = columnWidths(headings, cleanRows);
  const width = widths.reduce((total, column) => total + column, 0) + (widths.length - 1) * TABLE_COLUMN_GAP.length;
  return width <= (output.columns || DEFAULT_TERMINAL_COLUMNS)
    ? alignedTable(headings, cleanRows, widths)
    : itemBlocks(headers, cleanRows);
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
