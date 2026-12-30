import { requireFreshLogin } from '@exposemcp/hub/http/console-session.ts';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { problemSchema } from '@exposemcp/hub/http/schemas.ts';
import { z } from 'zod';
import { ALWAYS_ON_AUTO_APPROVAL, AUTO_APPROVAL_PATH, MAX_AUTO_APPROVAL_MCPS } from './auto-approval-constants.ts';
import { autoApprovalErrors } from './auto-approval-errors.ts';
import { autoApprovalSchema } from './auto-approval-schemas.ts';

const path = AUTO_APPROVAL_PATH;
const tags = ['clients'];

const alwaysOnNote =
  'Clients of the owner connect without approval (BE-103), and the owner limits access per client. This route stays only so that API v1 does not break.';

const alwaysOnConflict = problemSchema.describe(
  'auto_approval_always_on: clients of the owner connect without approval, so nothing can be turned off or limited here.',
);

/** Registers the old auto-approval routes. They show that it is always on and change nothing. */
export function registerAutoApprovalRoutes(app: RestApp): void {
  app.get(
    path,
    {
      config: { action: 'owner_only' },
      schema: {
        tags,
        summary: 'Show auto-approval',
        description: `Always returns enabled true for every exposed MCP. ${alwaysOnNote}`,
        response: { 200: autoApprovalSchema },
      },
    },
    async () => ALWAYS_ON_AUTO_APPROVAL,
  );
  app.put(
    path,
    {
      config: { action: 'owner_only' },
      preHandler: requireFreshLogin,
      schema: {
        tags,
        summary: 'Turn on auto-approval',
        description: `Without mcpIds, or with mcpIds null, it returns the same answer as GET and changes nothing. A list of MCP IDs returns 409 auto_approval_always_on, because a limit per MCP is not possible. ${alwaysOnNote}`,
        body: z.strictObject({
          mcpIds: z.array(z.string()).min(1).max(MAX_AUTO_APPROVAL_MCPS).nullable().default(null),
        }),
        response: { 200: autoApprovalSchema, 409: alwaysOnConflict },
      },
    },
    async ({ body }) => {
      if (body.mcpIds !== null) {
        throw autoApprovalErrors.autoApprovalAlwaysOn();
      }

      return ALWAYS_ON_AUTO_APPROVAL;
    },
  );
  app.delete(
    path,
    {
      config: { action: 'owner_only' },
      schema: {
        tags,
        summary: 'Turn off auto-approval',
        description: `Always returns 409 auto_approval_always_on, because it cannot be turned off. Block one client with PATCH /api/v1/clients/{credentialId} instead. ${alwaysOnNote}`,
        response: { 409: alwaysOnConflict },
      },
    },
    async (): Promise<never> => {
      throw autoApprovalErrors.autoApprovalAlwaysOn();
    },
  );
}
