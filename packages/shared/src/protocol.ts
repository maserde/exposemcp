import { z } from 'zod';

/** Raise this when a change breaks an older Hub or Relay (INF-03). */
export const RELAY_PROTOCOL_VERSION = 1;
/** The same for the connection between a Relay and its host runner. */
export const RUNNER_PROTOCOL_VERSION = 1;

/** Cloudflare closes a connection that is silent for 125 seconds (BE-25). */
export const HEARTBEAT_INTERVAL_MS = 25_000;
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
export const MAX_OPEN_CALLS = 100;
/** The Hub writes this text to its own log, so a Relay must not decide how long it is (BE-45). */
const MAX_ERROR_MESSAGE_LENGTH = 500;

const id = z.string().min(1).max(100);

/** The reason why a call failed on the platform. A failed tool is a normal result with `isError`. */
export const callErrorCodeSchema = z.enum([
  'relay_offline',
  'connection_lost',
  'mcp_not_found',
  'tool_not_found',
  'mcp_unavailable',
  'too_many_calls',
  'message_too_large',
  'cancelled',
  'internal_error',
]);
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
  z.object({ type: z.literal('mcps'), mcps: z.array(mcpSummarySchema) }),
  z.object({ type: z.literal('progress'), id, progress: progressSchema }),
  z.object({ type: z.literal('result'), id, result: toolResultSchema }),
  z.object({
    type: z.literal('error'),
    id,
    error: z.object({
      code: callErrorCodeSchema,
      message: z.string().transform((text) => text.slice(0, MAX_ERROR_MESSAGE_LENGTH)),
    }),
  }),
]);
export type RelayMessage = z.infer<typeof relayMessageSchema>;
