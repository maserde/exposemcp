import { z } from 'zod';
import { timestamp } from '../../http/schemas.ts';

export const relaySchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(['online', 'offline']),
  pairedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type RelayResponse = z.infer<typeof relaySchema>;
