import { integrationNames } from '@exposemcp/hub/settings/integrations.ts';
import { z } from 'zod';

export const integrationSchema = z.object({
  name: z.enum(integrationNames),
  configured: z.boolean(),
  settings: z.record(z.string(), z.string().nullable()).nullable(),
});

export type IntegrationResponse = z.infer<typeof integrationSchema>;
