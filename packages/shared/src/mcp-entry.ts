import { validateHeaderName, validateHeaderValue } from 'node:http';
import { z } from 'zod';
import { HOSTNAME_LABEL_PATTERN } from './hostname-label.ts';
import {
  managedCommandLimits,
  managedCommandMessages,
  managedEntryLimits,
  managedEntryMessages,
  managedSecretHeaders,
} from './mcp-entry-constants.ts';
import { mcpSecretMessages } from './mcp-secret-constants.ts';

/** Matches references wherever the Relay can expand them. */
export const VARIABLE_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)}/g;
export const mcpNameSchema = z.string().regex(HOSTNAME_LABEL_PATTERN);
const stringMap = z.record(z.string(), z.string());
const transportSchema = z.enum(['http', 'sse']);
export const urlEntrySchema = z.strictObject({
  url: z.string().min(1),
  type: transportSchema.default('http'),
  headers: stringMap.optional(),
});
export const httpUrlSchema = z.url({ protocol: /^https?$/ });
export const commandEntrySchema = z.strictObject({
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: stringMap.optional(),
});

/** Finds distinct reference names in the exact order they occur. */
export function mcpReferenceNames(...texts: string[]): string[] {
  return [
    ...new Set(texts.flatMap((text) => [...text.matchAll(VARIABLE_REFERENCE)].flatMap((match) => match[1] ?? []))),
  ];
}

/** Checks header syntax without exposing the parser error. */
function isValidHeader(name: string, value: string): boolean {
  try {
    validateHeaderName(name);
    validateHeaderValue(name, value);
    return true;
  } catch {
    return false;
  }
}

const managedAddress = z
  .string()
  .max(managedEntryLimits.addressChars, managedEntryMessages.addressLength)
  .check((ctx) => {
    const { value } = ctx;
    const parts = /^(https?:\/\/[^/?#\\]+)([^#]*)(#.*)?$/i.exec(value);
    const authority = parts?.[1] ?? '';
    const suffix = parts?.[2] ?? '';
    const fragment = parts?.[3] ?? '';
    const address = httpUrlSchema.safeParse(value.replace(VARIABLE_REFERENCE, 'reference'));
    const hasReferenceOutsidePath = mcpReferenceNames(authority, fragment).length > 0;
    const hasReferenceInPath = mcpReferenceNames(suffix).length > 0;
    const startsAfterHost = /^[/?]/.test(suffix);
    if (!authority || !address.success) {
      ctx.issues.push({ code: 'custom', message: managedEntryMessages.addressProtocol, input: value });
    } else if (hasReferenceOutsidePath || (hasReferenceInPath && !startsAfterHost)) {
      ctx.issues.push({ code: 'custom', message: mcpSecretMessages.addressReference, input: value });
    } else {
      const { username, password } = new URL(address.data);
      if (username || password) {
        ctx.issues.push({ code: 'custom', message: managedEntryMessages.addressCredentials, input: value });
      }
    }
  });

const managedHeaders = z
  .record(z.string(), z.string().max(managedEntryLimits.headerValueChars, managedEntryMessages.headerValueLength))
  .describe('At most 50 valid HTTP headers. Secret headers require a reference.')
  .check((ctx) => {
    const headers = Object.entries(ctx.value);
    if (headers.length > managedEntryLimits.headers) {
      ctx.issues.push({ code: 'custom', message: managedEntryMessages.headerCount, input: ctx.value });
      return;
    }
    for (const [name, value] of headers) {
      if (name.length > managedEntryLimits.headerNameChars) {
        // The long name is not part of the error, because errors are sent back.
        ctx.issues.push({ code: 'custom', message: managedEntryMessages.headerNameLength, input: ctx.value });
        continue;
      }
      const message =
        managedSecretHeaders.has(name.toLowerCase()) && !mcpReferenceNames(value).length
          ? managedEntryMessages.secretHeader
          : !isValidHeader(name, value)
            ? managedEntryMessages.invalidHeader
            : undefined;
      if (message) {
        ctx.issues.push({ code: 'custom', path: [name], message, input: value });
      }
    }
  });

export const managedUrlEntrySchema = urlEntrySchema.extend({
  url: managedAddress,
  type: z.enum(['http', 'sse'], { error: managedEntryMessages.transport }).default('http'),
  headers: managedHeaders.optional(),
});
export type ManagedUrlEntry = z.output<typeof managedUrlEntrySchema>;

export const environmentNameSchema = z
  .string()
  .max(managedCommandLimits.variableNameChars, managedCommandMessages.name)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, managedCommandMessages.name);
const argument = z
  .string()
  .max(managedCommandLimits.argumentChars)
  .refine((value) => !value.includes('\0'), managedCommandMessages.argument);
const environmentValue = z
  .string()
  .max(managedCommandLimits.variableValueChars)
  .refine((value) => !value.includes('\0'), managedCommandMessages.environment);

export const managedCommandEntrySchema = commandEntrySchema.extend({
  command: z
    .string()
    .min(1)
    .max(managedCommandLimits.commandChars)
    .refine((value) => !value.includes('\0'), managedCommandMessages.command)
    .refine((value) => !mcpReferenceNames(value).length, managedCommandMessages.command),
  args: z
    .array(argument, { error: managedCommandMessages.argumentList })
    .max(managedCommandLimits.arguments)
    .optional(),
  env: z
    .record(z.string(), environmentValue)
    .check((ctx) => {
      const names = Object.keys(ctx.value);
      if (names.length > managedCommandLimits.variables) {
        ctx.issues.push({ code: 'custom', message: managedCommandMessages.variableCount, input: ctx.value });
      }
      for (const name of names) {
        if (!environmentNameSchema.safeParse(name).success) {
          ctx.issues.push({ code: 'custom', path: [name], message: managedCommandMessages.name, input: name });
        }
      }
    })
    .optional(),
});

/** The two entry shapes accepted on the wire. */
export const managedEntryShape = z.union([managedUrlEntrySchema, managedCommandEntrySchema]);

/** Selects one schema for useful field errors while keeping both alternatives in OpenAPI. */
export const managedEntrySchema = z.preprocess((value, ctx) => {
  const object = typeof value === 'object' && value !== null && !Array.isArray(value);
  const hasCommand = object && Object.hasOwn(value, 'command');
  const hasUrl = object && Object.hasOwn(value, 'url');
  if (hasCommand === hasUrl) {
    ctx.issues.push({ code: 'custom', message: managedEntryMessages.entryKind, input: value });
    return z.NEVER;
  }
  const checked = (hasCommand ? managedCommandEntrySchema : managedUrlEntrySchema).safeParse(value);
  if (!checked.success) {
    ctx.issues.push(
      ...checked.error.issues.map(({ path, message }) => ({ code: 'custom' as const, path, message, input: value })),
    );
    return z.NEVER;
  }
  return checked.data;
}, managedEntryShape);
export const mcpEntrySchema = z.union([urlEntrySchema, commandEntrySchema]);
export type ManagedEntry = z.output<typeof managedEntryShape>;
export type RawMcpEntry = z.output<typeof mcpEntrySchema>;
export const mcpTransportSchema = z.enum(['http', 'sse', 'stdio']);
export type McpTransport = z.output<typeof mcpTransportSchema>;

/** Returns the exact address to which a secret is bound, or null for stdio. */
export function mcpSecretAddress(entry: RawMcpEntry): string | null {
  return 'url' in entry ? entry.url : null;
}

/** Finds distinct secret names in address/header or argument/environment order. */
export function mcpEntrySecretNames(entry: RawMcpEntry): string[] {
  return 'url' in entry
    ? mcpReferenceNames(entry.url, ...Object.values(entry.headers ?? {}))
    : mcpReferenceNames(...(entry.args ?? []), ...Object.values(entry.env ?? {}));
}

/** Identifies the transport without looking at resolved settings. */
export function mcpTransport(entry: RawMcpEntry): McpTransport {
  return 'url' in entry ? entry.type : 'stdio';
}
