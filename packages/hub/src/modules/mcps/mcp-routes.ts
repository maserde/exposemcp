import { requireFreshLogin } from '@exposemcp/hub/http/console-session.ts';
import { HttpProblem, sendProblem } from '@exposemcp/hub/http/problem.ts';
import { markOwnerChangeSaved, type RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, noContent, pageQuery, problemSchema, toPage } from '@exposemcp/hub/http/schemas.ts';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  createMcpSchema,
  mcpConfigurationSchema,
  mcpSchema,
  removeMcpConfigurationSchema,
  replaceMcpConfigurationSchema,
  toolSchema,
} from './mcp-schemas.ts';
import type { McpService } from './mcp-service.ts';
import {
  configurationValidationMessage,
  MAX_MCP_HOSTNAME_CHARS,
  MCP_CONFIGURATION_SEGMENT,
  MCPS_PATH,
  mcpLogEvents,
  TOOLS_PATH,
} from './mcps-constants.ts';
import { mcpErrors } from './mcps-errors.ts';

const mcpParams = z.object({ mcpId: z.string() });
const hostname = z
  .string()
  .max(MAX_MCP_HOSTNAME_CHARS)
  .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/, 'Use a full hostname in lowercase letters.');

/** Registers MCP and tool catalog routes, including exposure changes and tool review. */
export function registerMcpRoutes(app: RestApp, service: McpService): void {
  registerConfigurationRoutes(app, service);
  app.get(
    MCPS_PATH,
    {
      config: { action: 'mcps.read' },
      schema: { tags: ['mcps'], querystring: pageQuery, response: { 200: listOf(mcpSchema) } },
    },
    async ({ query }) => toPage(await service.list(), query),
  );
  app.get(
    `${MCPS_PATH}/:mcpId`,
    { config: { action: 'mcps.read' }, schema: { tags: ['mcps'], params: mcpParams, response: { 200: mcpSchema } } },
    async ({ params }) => service.get(params.mcpId),
  );
  app.patch(
    `${MCPS_PATH}/:mcpId`,
    {
      config: { action: 'mcps.manage' },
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
    { config: { action: 'mcps.manage' }, schema: { tags: ['mcps'], params: mcpParams, response: { 204: noContent } } },
    async (request, reply) => {
      await service.delete(request.params.mcpId, markOwnerChangeSaved(request));
      return reply.code(204).send(null);
    },
  );
  app.get(
    `${MCPS_PATH}/:mcpId/tools`,
    {
      config: { action: 'mcps.read' },
      schema: { tags: ['tools'], params: mcpParams, querystring: pageQuery, response: { 200: listOf(toolSchema) } },
    },
    async ({ params, query }) => toPage(await service.listTools(params.mcpId), query),
  );
  app.get(
    TOOLS_PATH,
    {
      config: { action: 'mcps.read' },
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
      config: { action: 'mcps.manage' },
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

const configurationErrors = {
  401: problemSchema.describe('unauthenticated: Login required.'),
  403: problemSchema.describe('action_required (mcps.configure), wrong_origin or fresh_login_needed'),
  404: problemSchema.describe('relay_not_found or mcp_not_found'),
  409: problemSchema.describe(
    'relay_management_not_allowed, relay_management_not_supported, mcp_name_taken or resource_changed',
  ),
  422: problemSchema.describe('validation_failed or secret_not_readable'),
  502: problemSchema.describe('relay_change_failed or relay_change_unknown'),
  503: problemSchema.describe('relay_offline'),
};

/** Registers MCP configuration routes for both the local socket and the console. */
function registerConfigurationRoutes(app: RestApp, service: McpService): void {
  const tags = ['mcps'];
  const configPath = `${MCPS_PATH}/:mcpId${MCP_CONFIGURATION_SEGMENT}`;
  app.post(
    MCPS_PATH,
    {
      config: { action: 'mcps.configure' },
      errorHandler: safeConfigurationError,
      preHandler: requireFreshLogin,
      schema: { tags, body: createMcpSchema, response: { 201: mcpSchema, ...configurationErrors } },
    },
    async (request, reply) => {
      const data = await service.add(request.body, { requestId: request.id, onSaved: markOwnerChangeSaved(request) });
      return reply.code(201).header('location', `${MCPS_PATH}/${data.id}`).send(data);
    },
  );
  app.get(
    configPath,
    {
      config: { action: 'mcps.configure' },
      errorHandler: safeConfigurationError,
      schema: { tags, params: mcpParams, response: { 200: mcpConfigurationSchema, ...configurationErrors } },
    },
    async ({ params, id }, reply) => {
      reply.header('cache-control', 'no-store');
      return service.readConfiguration(params.mcpId, id);
    },
  );
  app.put(
    configPath,
    {
      config: { action: 'mcps.configure' },
      errorHandler: safeConfigurationError,
      preHandler: requireFreshLogin,
      schema: {
        tags,
        params: mcpParams,
        body: replaceMcpConfigurationSchema,
        response: { 200: mcpConfigurationSchema, ...configurationErrors },
      },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      return service.replaceConfiguration(request.params.mcpId, request.body, {
        requestId: request.id,
        onSaved: markOwnerChangeSaved(request),
      });
    },
  );
  app.delete(
    configPath,
    {
      config: { action: 'mcps.configure' },
      errorHandler: safeConfigurationError,
      preHandler: requireFreshLogin,
      schema: {
        tags,
        params: mcpParams,
        querystring: removeMcpConfigurationSchema,
        response: { 204: noContent, ...configurationErrors },
      },
    },
    async (request, reply) => {
      await service.removeConfiguration(request.params.mcpId, request.query.expectedRevision, {
        requestId: request.id,
        onSaved: markOwnerChangeSaved(request),
      });
      return reply.code(204).send(null);
    },
  );
}

/** Prevents raw parse and validation diagnostics from carrying configuration into logs. */
function safeConfigurationError(error: FastifyError, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  if (error instanceof HttpProblem) {
    return sendProblem(error, request, reply);
  }
  if (error.validation) {
    const errors = error.validation.map(({ instancePath, keyword, message }) => ({
      field: instancePath.split('/').filter(Boolean).slice(0, 3).join('.'),
      message: keyword === 'unrecognized_keys' || !message ? configurationValidationMessage : message,
    }));
    return sendProblem(mcpErrors.invalidConfiguration(errors), request, reply);
  }
  request.log.error(
    { event: mcpLogEvents.configurationRequestFailed.event, errorType: error.name, code: error.code },
    mcpLogEvents.configurationRequestFailed.message,
  );
  return sendProblem(
    new HttpProblem(
      error.statusCode ?? 500,
      error.statusCode && error.statusCode < 500 ? 'invalid_request' : 'internal_error',
      configurationValidationMessage,
    ),
    request,
    reply,
  );
}
