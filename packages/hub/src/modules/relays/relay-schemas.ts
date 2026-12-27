import { timestamp } from '@exposemcp/hub/http/schemas.ts';
import { z } from 'zod';

export const relaySchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(['online', 'offline']),
  pairedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type RelayResponse = z.infer<typeof relaySchema>;
