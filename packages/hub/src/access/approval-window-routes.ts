import { z } from 'zod';
import type { RestApp } from '../http/rest-app.ts';
import { noContent, timestamp } from '../http/schemas.ts';
import { requireFreshLogin } from '../login/login-routes.ts';
import type { ApprovalWindow } from './approval-window.ts';

const path = '/api/v1/approval-window';
const tags = ['oauth-grants'];
const windowSchema = z.object({
  status: z.enum(['open', 'ended']),
  expiresAt: timestamp,
  mcpIds: z.array(z.string()).nullable().describe('Null means every exposed MCP.'),
  grantIds: z.array(z.string()).describe('The client apps that got access through this window.'),
});

export function registerApprovalWindowRoutes(app: RestApp, approvalWindow: ApprovalWindow): void {
  app.get(path, { schema: { tags, response: { 200: windowSchema } } }, async () => approvalWindow.get());
  app.put(
    path,
    {
      preHandler: requireFreshLogin,
      schema: {
        tags,
        body: z.strictObject({ mcpIds: z.array(z.string()).min(1).max(100).nullable().default(null) }),
        response: { 200: windowSchema },
      },
    },
    async ({ body }) => approvalWindow.open(body.mcpIds),
  );
  app.delete(path, { schema: { tags, response: { 204: noContent } } }, async (_request, reply) => {
    approvalWindow.close();
    return reply.code(204).send(null);
  });
}
