import { z } from 'zod';

/** The Hub uses the same rule, because the name can become part of a hostname. */
const mcpNameSchema = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/);
const configSchema = z.object({ mcpServers: z.record(z.string(), z.unknown()) });
const stringMap = z.record(z.string(), z.string());
const urlEntrySchema = z.strictObject({
  url: z.string().min(1),
  type: z.enum(['http', 'sse']).default('http'),
  headers: stringMap.optional(),
});
const httpUrlSchema = z.url({ protocol: /^https?$/ });
const commandEntrySchema = z.strictObject({
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: stringMap.optional(),
});

interface McpEntryIdentity {
  name: string;
  variableValues?: readonly string[];
}
export type McpUrlEntry = McpEntryIdentity & z.output<typeof urlEntrySchema>;
export type McpCommandEntry = McpEntryIdentity & z.output<typeof commandEntrySchema>;
export type McpEntry = McpUrlEntry | McpCommandEntry;
export interface McpConfig {
  entries: McpEntry[];
  errors: { name: string; message: string }[];
}

type Environment = Record<string, string | undefined>;
const VARIABLE_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)}/g;
const JSON_ERROR_POSITION = / at position \d+ \(line (\d+) column (\d+)\)$/;

/** Expands references once and records the values that need log masking. */
function resolveValue(value: string, env: Environment, name: string, variableValues: Set<string>): string {
  return value.replace(VARIABLE_REFERENCE, (_match: string, variable: string): string => {
    const resolved = Object.hasOwn(env, variable) ? env[variable] : undefined;
    if (resolved === undefined) {
      throw new Error(`Missing environment variable ${variable} for MCP ${name}.`);
    }
    variableValues.add(resolved);
    return resolved;
  });
}

/** Expand configured values without expanding record keys. */
function resolveMap(values: Record<string, string>, resolve: (value: string) => string): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, resolve(value)]));
}

/** Validate one entry, then expand its values. */
function parseEntry(name: string, value: unknown, env: Environment): McpEntry {
  if (!mcpNameSchema.safeParse(name).success) {
    throw new Error(
      'MCP name must be 1 to 40 lowercase letters, digits or hyphens, and start and end with a letter or digit.',
    );
  }
  const isUrl = typeof value === 'object' && value !== null && 'url' in value;
  const isCommand = typeof value === 'object' && value !== null && 'command' in value;
  if (isUrl === isCommand) {
    throw new Error('An MCP entry must be an object with exactly one of url or command.');
  }
  const variableValues = new Set<string>();
  const resolve = (text: string): string => resolveValue(text, env, name, variableValues);
  if (isUrl) {
    const parsed = urlEntrySchema.safeParse(value);
    if (!parsed.success) {
      throw new Error('A URL entry accepts only url (string), type (http or sse) and headers (string values).');
    }
    const url = resolve(parsed.data.url);
    if (!httpUrlSchema.safeParse(url).success) {
      throw new Error('MCP URL must be a valid HTTP or HTTPS URL.');
    }
    const headers = parsed.data.headers && resolveMap(parsed.data.headers, resolve);
    if (headers) {
      try {
        new Headers(headers);
      } catch (cause) {
        throw new Error('MCP headers contain an invalid name or value.', { cause });
      }
    }
    return {
      name,
      url,
      type: parsed.data.type,
      ...(headers && { headers }),
      ...(variableValues.size > 0 && { variableValues: [...variableValues] }),
    };
  }
  const parsed = commandEntrySchema.safeParse(value);
  if (!parsed.success) {
    throw new Error('A command entry accepts only command (string), args (strings) and env (string values).');
  }
  const { command, args, env: values } = parsed.data;
  return {
    name,
    command,
    ...(args && { args: args.map(resolve) }),
    ...(values && { env: resolveMap(values, resolve) }),
    ...(variableValues.size > 0 && { variableValues: [...variableValues] }),
  };
}

/** Parse a complete config and collect entry failures without losing valid MCPs. */
export function parseMcpConfig(text: string, env: Environment): McpConfig {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const position = error instanceof SyntaxError ? JSON_ERROR_POSITION.exec(error.message) : null;
    const location = position ? ` (line ${position[1]}, column ${position[2]})` : '';
    throw new Error(`mcp.json is not valid JSON${location}.`);
  }
  const config = configSchema.safeParse(value);
  if (!config.success) {
    throw new Error('mcpServers must be an object.');
  }
  const result: McpConfig = { entries: [], errors: [] };
  for (const [name, entry] of Object.entries(config.data.mcpServers)) {
    try {
      result.entries.push(parseEntry(name, entry, env));
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      result.errors.push({ name, message: error.message });
    }
  }
  return result;
}
