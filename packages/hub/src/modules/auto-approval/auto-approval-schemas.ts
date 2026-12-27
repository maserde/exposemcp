import { z } from 'zod';

export const autoApprovalSchema = z.object({
  enabled: z.boolean(),
  mcpIds: z.array(z.string()).nullable().describe('Null means every exposed MCP.'),
});

export type AutoApprovalResponse = z.infer<typeof autoApprovalSchema>;
