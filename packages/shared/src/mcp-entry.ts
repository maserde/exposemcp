import { validateHeaderName, validateHeaderValue } from 'node:http';
import { z } from 'zod';
import { HOSTNAME_LABEL_PATTERN } from './hostname-label.ts';
import { managedEntryLimits, managedEntryMessages, managedSecretHeaders } from './mcp-entry-constants.ts';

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

/** Checks for a variable reference without advancing the shared pattern. */
function hasVariableReference(text: string): boolean {
  return text.search(VARIABLE_REFERENCE) !== -1;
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
    const address = httpUrlSchema.safeParse(value);
    if (hasVariableReference(value)) {
      ctx.issues.push({ code: 'custom', message: managedEntryMessages.variableReference, input: value });
    } else if (!address.success) {
      ctx.issues.push({ code: 'custom', message: managedEntryMessages.addressProtocol, input: value });
    } else {
      const { username, password } = new URL(address.data);
      if (username || password) {
        ctx.issues.push({ code: 'custom', message: managedEntryMessages.addressCredentials, input: value });
      }
    }
  });

const managedHeaders = z
  .record(z.string(), z.string().max(managedEntryLimits.headerValueChars, managedEntryMessages.headerValueLength))
  .describe('At most 50 valid HTTP headers. Environment references and secret headers are not allowed.')
  .check((ctx) => {
    const headers = Object.entries(ctx.value);
    if (headers.length > managedEntryLimits.headers) {
      ctx.issues.push({ code: 'custom', message: managedEntryMessages.headerCount, input: ctx.value });
      return;
    }
    for (const [name, value] of headers) {
      const message = managedSecretHeaders.has(name.toLowerCase())
        ? managedEntryMessages.secretHeader
        : hasVariableReference(value)
          ? managedEntryMessages.variableReference
          : !isValidHeader(name, value)
            ? managedEntryMessages.invalidHeader
            : undefined;
      if (message) {
        ctx.issues.push({ code: 'custom', message, input: ctx.value });
      }
    }
  });

export const managedUrlEntrySchema = urlEntrySchema.extend({ url: managedAddress, headers: managedHeaders.optional() });
export type ManagedUrlEntry = z.output<typeof managedUrlEntrySchema>;
