import { resourceName, timestamp } from '@exposemcp/hub/http/schemas.ts';
import { accessSchema } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import { z } from 'zod';

export const accessGroupSchema = z.object({
  id: z.string(),
  name: resourceName,
  access: accessSchema,
  userCount: z.number().int(),
  apiKeyCount: z.number().int(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type AccessGroupResponse = z.infer<typeof accessGroupSchema>;
