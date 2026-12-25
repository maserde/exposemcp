import { z } from 'zod';
import { dockerEntryMessage } from './docker-entry.ts';

const configSchema = z.object({ mcpServers: z.record(z.string(), z.unknown()) });
const nameSchema = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/);
const entryTypeSchema = z
  .object({
    url: z.unknown().optional(),
    command: z.unknown().optional(),
    image: z.unknown().optional(),
  })
  .refine(({ url, command, image }) => [url, command, image].filter((value) => value !== undefined).length === 1);
const stringMap = z.record(z.string(), z.string());
const processOptions = {
  args: z.array(z.string()).optional(),
  env: stringMap.optional(),
};
const urlEntrySchema = z.strictObject({
  url: z.string().min(1),
  type: z.enum(['http', 'sse']).default('http'),
  headers: stringMap.optional(),
});
const httpUrlSchema = z.url({ protocol: /^https?$/ });
const commandEntrySchema = z.strictObject({
  command: z.string().min(1),
  runtime: z.enum(['container', 'host']).default('container'),
  ...processOptions,
});
const imageEntrySchema = z.strictObject({
  image: z.string().min(1),
  ...processOptions,
});

export type McpUrlEntry = { name: string } & z.output<typeof urlEntrySchema>;
export type McpEntry =
  | McpUrlEntry
  | ({ name: string } & z.output<typeof commandEntrySchema>)
  | ({ name: string } & z.output<typeof imageEntrySchema>);
export interface McpConfig {
  entries: McpEntry[];
  errors: { name: string; message: string }[];
}

type Environment = Record<string, string | undefined>;

/** Expand references once, without treating inherited properties as environment variables. */
function resolveValue(value: string, env: Environment, name: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)}/g, (_match: string, variable: string) => {
    const resolved = Object.hasOwn(env, variable) ? env[variable] : undefined;
    if (resolved === undefined) {
      throw new Error(`Missing environment variable ${variable} for MCP ${name}.`);
    }
    return resolved;
  });
}

/** Expand configured values without expanding record keys. */
function resolveMap(values: Record<string, string>, resolve: (value: string) => string): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, resolve(value)]));
}

function parseEntry(name: string, value: unknown, env: Environment): McpEntry {
  if (!nameSchema.safeParse(name).success) {
    throw new Error(
      'MCP name must be 1 to 40 lowercase letters, digits or hyphens, and start and end with a letter or digit.',
    );
  }
  const kind = entryTypeSchema.safeParse(value);
  if (!kind.success) {
    throw new Error('An MCP entry must be an object with exactly one of url, command or image.');
  }
  const resolve = (text: string) => resolveValue(text, env, name);
  if (kind.data.url !== undefined) {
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
    return { name, url, type: parsed.data.type, ...(headers && { headers }) };
  }
  const command = kind.data.command !== undefined;
  const parsed = command ? commandEntrySchema.safeParse(value) : imageEntrySchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      command
        ? 'A command entry requires a command string; optional fields are args (strings), env (string values) and runtime (container or host).'
        : 'An image entry requires an image string; optional fields are args (strings) and env (string values).',
    );
  }
  const entry = parsed.data;
  if ('command' in entry && entry.command === 'docker') {
    throw new Error(dockerEntryMessage(entry.args, entry.env));
  }
  return {
    name,
    ...entry,
    ...(entry.args && { args: entry.args.map(resolve) }),
    ...(entry.env && { env: resolveMap(entry.env, resolve) }),
  };
}

/** Parse a complete config and collect entry failures without losing valid MCPs. */
export function parseMcpConfig(text: string, env: Environment): McpConfig {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error('mcp.json is not valid JSON.', { cause });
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
