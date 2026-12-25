import { mcpNameSchema } from '@mcp-platform/shared';
import { z } from 'zod';
import { dockerEntryMessage } from './docker-entry.ts';

const configSchema = z.object({ mcpServers: z.record(z.string(), z.unknown()) });
type PackageCommand = 'npx' | 'uvx';
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const semver =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i;
const uvVersion =
  /^\d+(?:\.\d+)+(?:[-_.]?(?:a|b|c|rc|alpha|beta|pre|preview)[-_.]?\d*)?(?:-\d+|[-_.]?(?:post|rev|r)[-_.]?\d*)?(?:[-_.]?dev[-_.]?\d*)?(?:\+[\da-z]+(?:[-_.][\da-z]+)*)?$/i;

/** Find the first package argument or package-selecting option. */
function packageSpec(command: PackageCommand, args: string[]): string | undefined {
  const option = command === 'npx' ? '--package' : '--from';
  for (const [index, arg] of args.entries()) {
    if (arg === '--' || arg === option || (command === 'npx' && arg === '-p')) {
      const value = args[index + 1];
      return value && !value.startsWith('-') ? value : undefined;
    }
    if (arg.startsWith(`${option}=`)) {
      return arg.slice(option.length + 1) || undefined;
    }
    if (arg && !arg.startsWith('-')) {
      return arg;
    }
  }
  return undefined;
}

/** Split the version selector without mistaking the leading @ of a scope for a version. */
function splitPackage(spec: string): { name: string; selector: string } {
  const versionStart = spec.slice(1).search(/[@=<>!~]/) + 1;
  if (versionStart === 0) {
    return { name: spec, selector: '' };
  }
  return { name: spec.slice(0, versionStart), selector: spec.slice(versionStart) };
}

/** Check an exact version, not a dist tag or a range. */
export function isPinned(command: PackageCommand, args: string[]): boolean {
  const spec = packageSpec(command, args);
  if (!spec) {
    return false;
  }
  const { name, selector } = splitPackage(spec);
  if (!packageName.test(name)) {
    return false;
  }
  if (command === 'uvx' && selector.startsWith('==')) {
    return uvVersion.test(selector.slice(2));
  }
  if (!selector.startsWith('@')) {
    return false;
  }
  const version = selector.slice(1);
  if (command === 'uvx') {
    return uvVersion.test(version);
  }
  const match = semver.exec(version);
  return match !== null && !(match[1]?.split('.').some((part) => /^0\d+$/.test(part)) ?? false);
}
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
  warnings: { name: string; message: string }[];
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

/** Validate one entry, then expand its values and collect any package warning. */
function parseEntry(name: string, value: unknown, env: Environment, warnings: McpConfig['warnings']): McpEntry {
  if (!mcpNameSchema.safeParse(name).success) {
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
  const args = entry.args?.map(resolve);
  const resolvedEnv = entry.env && resolveMap(entry.env, resolve);
  if ('command' in entry && entry.runtime === 'container' && (entry.command === 'npx' || entry.command === 'uvx')) {
    const warning = packageWarning(entry.command, args ?? [], entry.args ?? []);
    if (warning) {
      warnings.push({ name, message: warning });
    }
  }
  return { name, ...entry, ...(args && { args }), ...(resolvedEnv && { env: resolvedEnv }) };
}

/** Use the resolved spec to check pinning, but never show an interpolated value. */
function packageWarning(command: PackageCommand, args: string[], configuredArgs: string[]): string | undefined {
  if (!packageSpec(command, args) || isPinned(command, args)) {
    return undefined;
  }
  const { name } = splitPackage(packageSpec(command, configuredArgs) ?? '');
  const label = packageName.test(name) ? name : '<package>';
  return `"${label}" has no fixed version, so it can change at any start. Add one, such as ${label}@1.2.3.`;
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
  const result: McpConfig = { entries: [], errors: [], warnings: [] };
  for (const [name, entry] of Object.entries(config.data.mcpServers)) {
    try {
      result.entries.push(parseEntry(name, entry, env, result.warnings));
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      result.errors.push({ name, message: error.message });
    }
  }
  return result;
}
