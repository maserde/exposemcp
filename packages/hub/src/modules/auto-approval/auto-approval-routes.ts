import { requireFreshLogin } from '@exposemcp/hub/http/console-session.ts';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { noContent } from '@exposemcp/hub/http/schemas.ts';
import { z } from 'zod';
import type { AutoApproval } from './auto-approval.ts';
import { AUTO_APPROVAL_PATH, MAX_AUTO_APPROVAL_MCPS } from './auto-approval-constants.ts';
import { autoApprovalSchema } from './auto-approval-schemas.ts';

const path = AUTO_APPROVAL_PATH;
const tags = ['clients'];
/** Registers owner routes for auto-approval, requiring a fresh login to enable it. */
export function registerAutoApprovalRoutes(app: RestApp, autoApproval: AutoApproval): void {
  app.get(
    path,
    { config: { action: 'owner_only' }, schema: { tags, response: { 200: autoApprovalSchema } } },
    async () => autoApproval.get(),
  );
  app.put(
    path,
    {
      config: { action: 'owner_only' },
      preHandler: requireFreshLogin,
      schema: {
        tags,
        body: z.strictObject({
          mcpIds: z.array(z.string()).min(1).max(MAX_AUTO_APPROVAL_MCPS).nullable().default(null),
        }),
        response: { 200: autoApprovalSchema },
      },
    },
    async ({ body }) => autoApproval.turnOn(body.mcpIds),
  );
  app.delete(
    path,
    { config: { action: 'owner_only' }, schema: { tags, response: { 204: noContent } } },
    async (_request, reply) => {
      await autoApproval.turnOff();
      return reply.code(204).send(null);
    },
  );
}
