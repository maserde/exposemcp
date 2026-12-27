import { timestamp } from '@exposemcp/hub/http/schemas.ts';
import { z } from 'zod';

export const mcpSchema = z.object({
  id: z.string(),
  name: z.string(),
  relayId: z.string(),
  exposed: z.boolean(),
  hostname: z.string().nullable(),
  url: z.string().nullable(),
  logInputs: z.boolean(),
  status: z.enum(['online', 'offline']),
  protocolVersion: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type McpResponse = z.infer<typeof mcpSchema>;
export const toolSchema = z.object({
  id: z.string(),
  mcpId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  review: z.enum(['new', 'changed', 'reviewed']),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type ToolResponse = z.infer<typeof toolSchema>;
