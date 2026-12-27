import { z } from 'zod';
import { resourceName, timestamp } from '../../http/schemas.ts';
import { accessSchema } from '../access-grants/access-grants-schemas.ts';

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
