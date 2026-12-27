import { z } from 'zod';
import { requireFreshLogin } from '../http/console-session.ts';
import type { RestApp } from '../http/rest-app.ts';
import { noContent } from '../http/schemas.ts';
import { AUTO_APPROVAL_PATH, MAX_AUTO_APPROVAL_MCPS } from '../modules/auto-approval/auto-approval-constants.ts';
import type { AutoApproval } from './auto-approval.ts';

const path = AUTO_APPROVAL_PATH;
const tags = ['clients'];
const stateSchema = z.object({
  enabled: z.boolean(),
  mcpIds: z.array(z.string()).nullable().describe('Null means every exposed MCP.'),
});

export type AutoApprovalResponse = z.infer<typeof stateSchema>;

/** Registers owner routes for auto-approval, requiring a fresh login to enable it. */
export function registerAutoApprovalRoutes(app: RestApp, autoApproval: AutoApproval): void {
  app.get(path, { schema: { tags, response: { 200: stateSchema } } }, async () => autoApproval.get());
  app.put(
    path,
    {
      preHandler: requireFreshLogin,
      schema: {
        tags,
        body: z.strictObject({
          mcpIds: z.array(z.string()).min(1).max(MAX_AUTO_APPROVAL_MCPS).nullable().default(null),
        }),
        response: { 200: stateSchema },
      },
    },
    async ({ body }) => autoApproval.turnOn(body.mcpIds),
  );
  app.delete(path, { schema: { tags, response: { 204: noContent } } }, async (_request, reply) => {
    await autoApproval.turnOff();
    return reply.code(204).send(null);
  });
}
