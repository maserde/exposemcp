import { z } from 'zod';

export const accessSchema = z.array(
  z.object({ mcpId: z.string(), includeFutureTools: z.boolean(), toolIds: z.array(z.string()) }),
);

export const accessInput = z
  .array(
    z.strictObject({
      mcpId: z.string(),
      includeFutureTools: z.boolean().default(false),
      toolIds: z.array(z.string()).max(1000).optional().describe('Without it, all current tools are allowed.'),
    }),
  )
  .max(100);

export const accessGroupIds = z.array(z.string()).max(100);
