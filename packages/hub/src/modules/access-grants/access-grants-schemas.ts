import { z } from 'zod';
import {
  MAX_GRANTED_TOOLS_PER_MCP,
  MAX_GROUPS_PER_ACCESS_CHANGE,
  MAX_MCPS_PER_ACCESS_CHANGE,
} from '../../access/access-constants.ts';

export const accessSchema = z.array(
  z.object({ mcpId: z.string(), includeFutureTools: z.boolean(), toolIds: z.array(z.string()) }),
);

export type AccessResponse = z.infer<typeof accessSchema>;

export const accessInput = z
  .array(
    z.strictObject({
      mcpId: z.string(),
      includeFutureTools: z.boolean().default(false),
      toolIds: z
        .array(z.string())
        .max(MAX_GRANTED_TOOLS_PER_MCP)
        .optional()
        .describe('Without it, all current tools are allowed.'),
    }),
  )
  .max(MAX_MCPS_PER_ACCESS_CHANGE);

export type CliAccessInput = z.infer<typeof accessInput>[number];

export const accessGroupIds = z.array(z.string()).max(MAX_GROUPS_PER_ACCESS_CHANGE);
