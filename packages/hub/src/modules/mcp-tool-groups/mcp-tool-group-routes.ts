import { requireFreshLogin } from '@exposemcp/hub/http/console-session.ts';
import { managementActor } from '@exposemcp/hub/http/management-actor.ts';
import { markOwnerChangeSaved, type RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, noContent, pageQuery, resourceName, toPage } from '@exposemcp/hub/http/schemas.ts';
import { accessInput, accessSchema } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import { z } from 'zod';
import { groupSettings, mcpToolGroupSchema } from './mcp-tool-group-schemas.ts';
import type { McpToolGroupService } from './mcp-tool-group-service.ts';
import { MCP_TOOL_GROUPS_PATH } from './mcp-tool-groups-constants.ts';

// "access group" is the old name of "MCP tool group" (BE-90).
const legacyGroupPath = '/api/v1/access-groups';
const tags = ['mcp-tool-groups'];
const params = z.object({ mcpToolGroupId: z.string() });
const input = z.strictObject({ name: resourceName, access: accessInput.optional() });
const patch = input.partial().extend({ ...groupSettings.shape, expectedAccess: accessSchema.optional() });

/** Registers MCP tool group routes, requiring a fresh login for create, update, and delete. */
export function registerMcpToolGroupRoutes(app: RestApp, service: McpToolGroupService): void {
  registerGroupPath(app, service, MCP_TOOL_GROUPS_PATH, false);
  registerGroupPath(app, service, legacyGroupPath, true);
}

/** Shares handlers and authorization between the canonical and hidden legacy paths. */
function registerGroupPath(app: RestApp, service: McpToolGroupService, path: string, hide: boolean): void {
  app.get(
    path,
    {
      config: { action: 'mcp_tool_groups.read' },
      schema: { hide, tags, querystring: pageQuery, response: { 200: listOf(mcpToolGroupSchema) } },
    },
    async ({ query }) => toPage(await service.list(), query),
  );
  app.get(
    `${path}/:mcpToolGroupId`,
    {
      config: { action: 'mcp_tool_groups.read' },
      schema: { hide, tags, params, response: { 200: mcpToolGroupSchema } },
    },
    async ({ params }) => service.get(params.mcpToolGroupId),
  );
  app.post(
    path,
    {
      config: { action: 'mcp_tool_groups.manage' },
      preHandler: requireFreshLogin,
      schema: { hide, tags, body: input, response: { 201: mcpToolGroupSchema } },
    },
    async (request, reply) => {
      const created = await service.create(request.body, request.id, managementActor(request));
      return reply.code(201).header('location', `${MCP_TOOL_GROUPS_PATH}/${created.id}`).send(created);
    },
  );
  app.patch(
    `${path}/:mcpToolGroupId`,
    {
      config: { action: 'mcp_tool_groups.manage' },
      preHandler: requireFreshLogin,
      schema: { hide, tags, params, body: patch, response: { 200: mcpToolGroupSchema } },
    },
    async (request) =>
      service.update(
        request.params.mcpToolGroupId,
        request.body,
        request.id,
        managementActor(request),
        markOwnerChangeSaved(request),
      ),
  );
  app.delete(
    `${path}/:mcpToolGroupId`,
    {
      config: { action: 'mcp_tool_groups.manage' },
      preHandler: requireFreshLogin,
      schema: { hide, tags, params, response: { 204: noContent } },
    },
    async (request, reply) => {
      await service.delete(request.params.mcpToolGroupId, request.id, markOwnerChangeSaved(request));
      return reply.code(204).send(null);
    },
  );
}
