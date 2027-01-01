import { pageQuery, timestamp } from '@exposemcp/hub/http/schemas.ts';
import { z } from 'zod';

export const activityResult = z.enum(['success', 'failed', 'denied', 'cancelled']);
export const activityItem = z.object({
  id: z.string(),
  time: timestamp,
  userEmail: z.string().nullable(),
  credentialId: z.string(),
  credentialName: z.string(),
  credentialType: z.enum(['oauth_grant', 'api_key']),
  mcpId: z.string(),
  mcp: z.string(),
  mcpToolGroupId: z.string().nullable(),
  mcpToolGroup: z.string().nullable(),
  tool: z.string(),
  result: activityResult,
  code: z.string().nullable(),
  durationMs: z.number().int().nonnegative(),
  requestId: z.string(),
});
export const activityQuery = pageQuery.extend({
  userEmail: z.email().optional(),
  credentialId: z.string().optional(),
  mcpId: z.string().optional(),
  result: activityResult.optional(),
  from: timestamp.optional(),
  to: timestamp.optional(),
});
export type ActivityItem = z.infer<typeof activityItem>;
export type ActivityQuery = z.infer<typeof activityQuery>;
