import { timestamp } from '@exposemcp/hub/http/schemas.ts';
import { accessSchema, mcpToolGroupIds } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import { z } from 'zod';

export const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  mcpIds: z.array(z.string()),
  name: z.string().nullable(),
  pictureUrl: z.string().nullable(),
  roleId: z.string().nullable(),
  mcpToolGroupIds,
  access: accessSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type UserResponse = z.infer<typeof userSchema>;

const replacedAccess = z.array(z.object({ clientId: z.string(), mcpId: z.string(), toolIds: z.array(z.string()) }));

export type ReplacedAccessResponse = z.infer<typeof replacedAccess>;

export const deliverySchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('sent'), reason: z.null() }),
  z.object({ status: z.literal('link_only'), loginUrl: z.url() }),
]);

export type InvitationDelivery = z.infer<typeof deliverySchema>;

const invitation = z.discriminatedUnion('status', [
  ...deliverySchema.options,
  z.object({ status: z.literal('failed'), reason: z.string() }),
]);
export const createdUserSchema = userSchema.extend({ replacedAccess, invitation });

export type CreateUserResponse = z.infer<typeof createdUserSchema>;

export const userToolSchema = z.object({
  id: z.string(),
  name: z.string(),
  mcpId: z.string(),
  sources: z.array(
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('direct') }),
      z.object({ type: z.literal('mcp_tool_group'), mcpToolGroupId: z.string() }),
    ]),
  ),
});

export type UserToolResponse = z.infer<typeof userToolSchema>;
