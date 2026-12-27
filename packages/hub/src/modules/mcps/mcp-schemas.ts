import { timestamp } from '@exposemcp/hub/http/schemas.ts';
import {
  encryptedSecretsSchema,
  managedConfigurationSchema,
  managedEntrySchema,
  managedEntryShape,
  managedRevisionSchema,
  mcpNameSchema,
  secretNameSchema,
} from '@exposemcp/shared';
import { z } from 'zod';

export const mcpSchema = z.object({
  id: z.string(),
  name: z.string(),
  relayId: z.string(),
  exposed: z.boolean(),
  hostname: z.string().nullable(),
  url: z.string().nullable(),
  logInputs: z.boolean(),
  status: z.enum(['online', 'offline']),
  protocolVersion: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type McpResponse = z.infer<typeof mcpSchema>;
export const toolSchema = z.object({
  id: z.string(),
  mcpId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  review: z.enum(['new', 'changed', 'reviewed']),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type ToolResponse = z.infer<typeof toolSchema>;

export const createMcpSchema = z.strictObject({
  relayId: z.string().min(1),
  name: mcpNameSchema,
  configuration: managedEntrySchema,
  secrets: encryptedSecretsSchema.optional(),
});
export const replaceMcpConfigurationSchema = z.strictObject({
  configuration: managedEntrySchema,
  secrets: encryptedSecretsSchema.optional(),
  expectedRevision: managedRevisionSchema,
});
export const removeMcpConfigurationSchema = z.strictObject({ expectedRevision: managedRevisionSchema });
export const mcpConfigurationSchema = z.discriminatedUnion('hidden', [
  managedConfigurationSchema.options[0]
    .omit({ entry: true })
    .extend({ configuration: z.null(), secretNames: z.array(secretNameSchema), envNames: z.array(z.string()) }),
  managedConfigurationSchema.options[1].omit({ entry: true }).extend({
    configuration: managedEntryShape,
    secretNames: z.array(secretNameSchema),
    envNames: z.array(z.string()),
  }),
]);
export type McpConfigurationResponse = z.output<typeof mcpConfigurationSchema>;
export type CreateMcpInput = z.output<typeof createMcpSchema>;
export type ReplaceMcpConfigurationInput = z.output<typeof replaceMcpConfigurationSchema>;
