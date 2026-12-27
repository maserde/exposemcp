import {
  callErrorCodes,
  MAX_ERROR_MESSAGE_CHARS,
  MAX_MESSAGE_ID_CHARS,
} from '@exposemcp/shared/connection/connection-constants.ts';
import { z } from 'zod';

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
]);
export type HubMessage = z.infer<typeof hubMessageSchema>;

/** Messages from a Relay to the Hub, after both sides proved their identity. */
export const relayMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('mcps'),
    mcps: z.array(mcpSummarySchema),
    managementLevel: managementLevelSchema.optional().catch(undefined),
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
]);
export type RelayMessage = z.infer<typeof relayMessageSchema>;
