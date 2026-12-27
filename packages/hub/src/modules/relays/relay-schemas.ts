import { timestamp } from '@exposemcp/hub/http/schemas.ts';
import { managementLevelSchema } from '@exposemcp/shared';
import { z } from 'zod';

export const relaySchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(['online', 'offline']),
  managementLevel: managementLevelSchema.nullable(),
  pairedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type RelayResponse = z.infer<typeof relaySchema>;
