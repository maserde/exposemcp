import { actionSchema } from '@exposemcp/hub/http/actions.ts';
import { resourceName, timestamp } from '@exposemcp/hub/http/schemas.ts';
import { z } from 'zod';
import { RESERVED_ROLE_NAMES } from './roles-constants.ts';
import { reservedRoleNameMessage } from './roles-errors.ts';

const roleName = resourceName.refine((name) => !RESERVED_ROLE_NAMES.has(name.toLowerCase()), reservedRoleNameMessage);

export const createRoleSchema = z.strictObject({ name: roleName, actions: z.array(actionSchema).min(1) });
export const updateRoleSchema = createRoleSchema.partial().extend({ expectedActions: z.array(z.string()).optional() });
export type CreateRoleInput = z.infer<typeof createRoleSchema>;
export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;

export const roleSchema = z.object({
  id: z.string(),
  name: z.string(),
  actions: z.array(z.string()),
  userCount: z.number().int().nonnegative(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Role = z.infer<typeof roleSchema>;
