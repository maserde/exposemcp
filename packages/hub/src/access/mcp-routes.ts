import { z } from 'zod';
import { markOwnerChangeSaved, type RestApp } from '../http/rest-app.ts';
import { listOf, noContent, pageQuery, timestamp, toPage } from '../http/schemas.ts';
import { MAX_MCP_HOSTNAME_CHARS, MCPS_PATH, TOOLS_PATH } from '../modules/mcps/mcps-constants.ts';
import type { McpService } from './mcp-service.ts';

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
const mcpParams = z.object({ mcpId: z.string() });
const hostname = z
  .string()
  .max(MAX_MCP_HOSTNAME_CHARS)
  .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/, 'Use a full hostname in lowercase letters.');

/** Registers the owner MCP and tool catalog routes, including exposure changes and tool review. */
export function registerMcpRoutes(app: RestApp, service: McpService): void {
  app.get(
    MCPS_PATH,
    { schema: { tags: ['mcps'], querystring: pageQuery, response: { 200: listOf(mcpSchema) } } },
    async ({ query }) => toPage(await service.list(), query),
  );
  app.get(
    `${MCPS_PATH}/:mcpId`,
    { schema: { tags: ['mcps'], params: mcpParams, response: { 200: mcpSchema } } },
    async ({ params }) => service.get(params.mcpId),
  );
  app.patch(
    `${MCPS_PATH}/:mcpId`,
    {
      schema: {
        tags: ['mcps'],
        params: mcpParams,
        body: z.strictObject({ exposed: z.boolean(), hostname, logInputs: z.boolean() }).partial(),
        response: { 200: mcpSchema },
      },
    },
    async (request) => service.update(request.params.mcpId, request.body, markOwnerChangeSaved(request)),
  );
  app.delete(
    `${MCPS_PATH}/:mcpId`,
    { schema: { tags: ['mcps'], params: mcpParams, response: { 204: noContent } } },
    async (request, reply) => {
      await service.delete(request.params.mcpId, markOwnerChangeSaved(request));
      return reply.code(204).send(null);
    },
  );
  app.get(
    `${MCPS_PATH}/:mcpId/tools`,
    {
      schema: { tags: ['tools'], params: mcpParams, querystring: pageQuery, response: { 200: listOf(toolSchema) } },
    },
    async ({ params, query }) => toPage(await service.listTools(params.mcpId), query),
  );
  app.get(
    TOOLS_PATH,
    {
      schema: {
        tags: ['tools'],
        querystring: pageQuery.extend({ review: z.enum(['new', 'changed', 'reviewed']).optional() }),
        response: { 200: listOf(toolSchema) },
      },
    },
    async ({ query }) => toPage(await service.listAllTools(query.review), query),
  );
  app.patch(
    `${TOOLS_PATH}/:toolId`,
    {
      schema: {
        tags: ['tools'],
        params: z.object({ toolId: z.string() }),
        body: z.strictObject({ review: z.literal('reviewed') }),
        response: { 200: toolSchema },
      },
    },
    async ({ params }) => service.markToolReviewed(params.toolId),
  );
}
