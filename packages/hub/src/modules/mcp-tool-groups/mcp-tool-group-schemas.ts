import { resourceName, timestamp } from '@exposemcp/hub/http/schemas.ts';
import { accessSchema } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import { mcpNameSchema } from '@exposemcp/shared';
import { z } from 'zod';
import { MAX_GROUP_LABEL_CHARS } from './mcp-tool-groups-constants.ts';
import { groupLabelError } from './mcp-tool-groups-errors.ts';

const prefixSchema = z.strictObject({ mcpId: z.string(), prefix: mcpNameSchema });

export const groupSettings = z.strictObject({
  label: z
    .string()
    .regex(/^\P{Cc}*$/u, groupLabelError)
    .trim()
    .min(1, groupLabelError)
    .refine((label) => Array.from(label).length <= MAX_GROUP_LABEL_CHARS, groupLabelError)
    .nullable()
    .optional(),
  link: z.strictObject({ enabled: z.boolean().optional(), slug: resourceName.optional() }).optional(),
  prefixes: z.array(prefixSchema.extend({ prefix: mcpNameSchema.nullable() })).optional(),
});

export type GroupSettings = z.infer<typeof groupSettings>;

export const mcpToolGroupSchema = z.object({
  id: z.string(),
  name: resourceName,
  label: z.string().nullable(),
  link: z.object({ enabled: z.boolean(), hostname: z.string().nullable(), url: z.string().nullable() }),
  prefixes: z.array(prefixSchema),
  hiddenMcpIds: z.array(z.string()),
  access: accessSchema,
  userCount: z.number().int(),
  apiKeyCount: z.number().int(),
  clientCount: z.number().int(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type McpToolGroupResponse = z.infer<typeof mcpToolGroupSchema>;
