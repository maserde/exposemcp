import { timestamp } from '@exposemcp/hub/http/schemas.ts';
import { encryptionPublicKeySchema, managementLevelSchema } from '@exposemcp/shared';
import { z } from 'zod';

export const relaySchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(['online', 'offline']),
  managementLevel: managementLevelSchema.nullable(),
  encryptionKey: encryptionPublicKeySchema.nullable(),
  pairedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type RelayResponse = z.infer<typeof relaySchema>;
