import { z } from 'zod';

export const publicAddressSchema = z.object({
  type: z.enum(['tunnel', 'dns_record', 'oauth_resource', 'redirect_uri']),
  name: z.string(),
  status: z.enum(['ok', 'external', 'conflict', 'changed', 'missing', 'not_created', 'not_needed', 'unknown']),
  error: z.string().nullable(),
});

export type PublicAddressResponse = z.infer<typeof publicAddressSchema>;
