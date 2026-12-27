import {
  callErrorCodes,
  MAX_ERROR_MESSAGE_CHARS,
  MAX_MESSAGE_ID_CHARS,
} from '@exposemcp/shared/connection/connection-constants.ts';
import { z } from 'zod';
import { managedEntryShape, mcpNameSchema, mcpTransportSchema } from './mcp-entry.ts';
import { encryptedSecretsSchema, encryptionAdvertisementSchema, secretNameSchema } from './mcp-secret.ts';

const id = z.string().min(1).max(MAX_MESSAGE_ID_CHARS);

/** The reason why a call failed on the platform. A failed tool is a normal result with `isError`. */
export const callErrorCodeSchema = z.enum(Object.values(callErrorCodes));
export type CallErrorCode = z.infer<typeof callErrorCodeSchema>;

export const toolSchema = z.looseObject({
  name: z.string().min(1),
  description: z.string().optional(),
  inputSchema: z.looseObject({ type: z.literal('object') }),
});
export type Tool = z.infer<typeof toolSchema>;

export const toolResultSchema = z.looseObject({
  content: z.array(z.looseObject({ type: z.string() })),
  isError: z.boolean().optional(),
});
export type ToolResult = z.infer<typeof toolResultSchema>;

export const progressSchema = z.object({
  progress: z.number(),
  total: z.number().optional(),
  message: z.string().optional(),
});
export type Progress = z.infer<typeof progressSchema>;

export const mcpSummarySchema = z.object({
  name: z.string().min(1),
  status: z.enum(['online', 'offline']),
  protocolVersion: z.string().nullable(),
  tools: z.array(toolSchema),
});
export type McpSummary = z.infer<typeof mcpSummarySchema>;

/** Relay management levels in order from least to most rights; the order matters when checking for a raise. */
export const managementLevelSchema = z.enum(['off', 'url', 'all']);
export type ManagementLevel = z.infer<typeof managementLevelSchema>;

export const managedRevisionSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const manageOperationSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read'), name: mcpNameSchema }),
  z.strictObject({
    action: z.literal('add'),
    name: mcpNameSchema,
    entry: z.unknown(),
    secrets: encryptedSecretsSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('replace'),
    name: mcpNameSchema,
    entry: z.unknown(),
    secrets: encryptedSecretsSchema.optional(),
    expectedRevision: managedRevisionSchema,
  }),
  z.strictObject({ action: z.literal('remove'), name: mcpNameSchema, expectedRevision: managedRevisionSchema }),
]);
export type ManageOperation = z.infer<typeof manageOperationSchema>;

const managedConfigFields = {
  headerNames: z.array(z.string()),
  secretNames: z.array(secretNameSchema).optional(),
  revision: managedRevisionSchema,
};
const allConfigFields = {
  ...managedConfigFields,
  transport: mcpTransportSchema.nullable(),
  envNames: z.array(z.string()).optional(),
};
/** Configuration understood by a Hub that manages both addresses and commands. */
export const managedConfigurationSchema = z.discriminatedUnion('hidden', [
  z.object({ ...allConfigFields, hidden: z.literal(true), entry: z.null() }),
  z.object({ ...allConfigFields, hidden: z.literal(false), entry: managedEntryShape }),
]);
export type ManagedConfiguration = z.infer<typeof managedConfigurationSchema>;

export const managedRefusalCodeSchema = z.enum([
  'not_allowed',
  'name_taken',
  'not_found',
  'changed',
  'invalid',
  'failed',
  'secret_missing',
  'secret_not_readable',
]);
export type ManagedRefusalCode = z.infer<typeof managedRefusalCodeSchema>;
const refusedResult = z.object({
  status: z.literal('refused'),
  code: managedRefusalCodeSchema.catch('failed'),
  secretNames: z.array(secretNameSchema).optional(),
});
export const managedResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('done'), configuration: managedConfigurationSchema.nullable() }),
  refusedResult,
]);
export type ManagedResult = z.infer<typeof managedResultSchema>;

/** Messages from the Hub to a Relay, after both sides proved their identity. */
export const hubMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('call'),
    id,
    requestId: id,
    mcp: z.string().min(1),
    tool: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()),
  }),
  z.object({ type: z.literal('cancel'), id }),
  z.object({ type: z.literal('manage'), id, requestId: id, change: z.string(), proof: z.string().min(1) }),
]);
export type HubMessage = z.infer<typeof hubMessageSchema>;

const relayMessages = [
  z.object({
    type: z.literal('mcps'),
    mcps: z.array(mcpSummarySchema),
    managementLevel: managementLevelSchema.optional().catch(undefined),
    encryptionKey: encryptionAdvertisementSchema.optional().catch(undefined),
  }),
  z.object({ type: z.literal('progress'), id, progress: progressSchema }),
  z.object({ type: z.literal('result'), id, result: toolResultSchema }),
  z.object({
    type: z.literal('error'),
    id,
    error: z.object({
      code: callErrorCodeSchema,
      message: z.string().transform((text) => text.slice(0, MAX_ERROR_MESSAGE_CHARS)),
    }),
  }),
] as const;

/** Reads every Relay message including stdio configuration replies. */
export const relayMessageSchema = z.discriminatedUnion('type', [
  ...relayMessages,
  z.object({ type: z.literal('managed'), id, result: managedResultSchema }),
]);
export type RelayMessage = z.infer<typeof relayMessageSchema>;
