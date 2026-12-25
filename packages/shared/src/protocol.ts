import { z } from 'zod';
import { logEntrySchema } from './logging/reader.ts';

/** Raise this when a change breaks an older Hub or Relay (INF-03). */
export const RELAY_PROTOCOL_VERSION = 1;

/** Cloudflare closes a connection that is silent for 125 seconds (BE-25). */
export const HEARTBEAT_INTERVAL_MS = 25_000;
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
export const MAX_OPEN_CALLS = 100;
/** The most log lines in one message of a Relay (BE-34). */
export const MAX_LOG_ENTRIES = 250;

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
  /** The Hub saved a batch of log lines, so the Relay can continue with the next one (BE-42). */
  z.object({ type: z.literal('logs_saved'), id }),
]);
export type HubMessage = z.infer<typeof hubMessageSchema>;

/** Messages from a Relay to the Hub, after both sides proved their identity. */
export const relayMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('mcps'), mcps: z.array(mcpSummarySchema) }),
  z.object({
    type: z.literal('logs'),
    id,
    // The level becomes a label in Loki, so only a few values are allowed.
    entries: z
      .array(logEntrySchema.extend({ level: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']) }))
      .max(MAX_LOG_ENTRIES),
  }),
  z.object({ type: z.literal('progress'), id, progress: progressSchema }),
  z.object({ type: z.literal('result'), id, result: toolResultSchema }),
  z.object({
    type: z.literal('error'),
    id,
    error: z.object({ code: callErrorCodeSchema, message: z.string() }),
  }),
]);
export type RelayMessage = z.infer<typeof relayMessageSchema>;
