import { randomUUID } from 'node:crypto';
import { auditFileLogEvents } from '@exposemcp/hub/audit/audit-constants.ts';
import type { AuditLog, AuditToolCall } from '@exposemcp/hub/audit/audit-log.ts';
import type { ActivityStore } from '@exposemcp/hub/modules/activity/activity-store.ts';
import { MCP_PATH } from '@exposemcp/hub/modules/external-resources/mcp-address.ts';
import type { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import { relayErrors } from '@exposemcp/hub/modules/relays/relays-errors.ts';
import {
  CallError,
  callErrorCodes,
  MAX_LOG_TOOL_NAME_CHARS,
  type McpSummary,
  type ToolResult,
  toolCallLogEvents,
} from '@exposemcp/shared';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { McpHandlerRequestOptions } from '@modelcontextprotocol/server';
import { createMcpHandler, isLegacyRequest, Server } from '@modelcontextprotocol/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import { mcpEndpointLogEvents, SESSION_HEADER } from './mcp-endpoint-constants.ts';
import { mcpEndpointErrors } from './mcp-endpoint-errors.ts';
import { OpenCalls } from './open-calls.ts';

const cancelSchema = z.object({
  method: z.literal('notifications/cancelled'),
  params: z.object({ requestId: z.union([z.string(), z.number()]) }),
});

/** The MCP that a request is for. */
export interface McpTarget {
  relayId: string;
  mcp: string;
}

/** What a credential may do with one MCP. */
export interface CallAccess extends McpTarget {
  credentialId: string;
  credentialName: string;
  credentialType: 'oauth_grant' | 'api_key';
  userEmail: string | null;
  mcpId: string;
  /** Null for an API key. */
  clientId: string | null;
  /** Whether the inputs of calls are written to the audit log (BE-22). */
  logInputs: boolean;
  /** Checks whether the authorized credential may use the named tool on this MCP. */
  allows: (tool: string) => boolean;
}

export interface McpEndpointOptions {
  relays: RelayConnections;
  /** Finds the MCP and checks the credential of a request, or throws an `HttpProblem`. */
  authorize: (request: FastifyRequest) => Promise<CallAccess>;
  audit: Pick<AuditLog, 'record'>;
  activity: Pick<ActivityStore, 'record'> | undefined;
  logger: Logger;
}

/** What the SDK passes from the HTTP request to the MCP handlers. It never contains the credential itself. */
interface CallContext extends CallAccess {
  requestId: string;
  sessionId: string | undefined;
}

/** Serves `/mcp` as Streamable HTTP, for clients on old and new protocol revisions (BE-07, BE-28). */
export function registerMcpEndpoint(
  app: FastifyInstance,
  { relays, authorize, audit, activity, logger }: McpEndpointOptions,
): void {
  const openCalls = new OpenCalls();

  const handler = createMcpHandler(({ authInfo }) => createServer(authInfo?.extra as unknown as CallContext), {
    // Always stream, so the SDK sends keep-alive data during silent calls. Cloudflare ends a silent request after 125 seconds.
    responseMode: 'sse',
    /** Logs failures reported by the MCP HTTP handler. */
    onerror: (error: Error): void =>
      logger.warn(
        { event: mcpEndpointLogEvents.mcpRequestError.event, error },
        mcpEndpointLogEvents.mcpRequestError.message,
      ),
  });

  const nodeHandler = toNodeHandler({
    /** Adds a compatibility session ID to legacy MCP POST responses when the client did not supply one. */
    async fetch(request: Request, options: McpHandlerRequestOptions | undefined): Promise<Response> {
      const response = await handler.fetch(request, options);
      if (
        request.method !== 'POST' ||
        request.headers.has(SESSION_HEADER) ||
        !(await isLegacyRequest(request, options?.parsedBody))
      ) {
        return response;
      }
      // Some older clients expect a session ID (BE-38). It only helps to find open calls and never decides access.
      const headers = new Headers(response.headers);
      headers.set(SESSION_HEADER, randomUUID());
      return new Response(response.body, { status: response.status, headers });
    },
  });

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: MCP_PATH,
    /** Authorizes the request, handles matching cancellation notices, and hands the response to the MCP SDK. */
    handler: async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const access = await authorize(request);
      const { credentialId } = access;
      const sessionId = request.headers[SESSION_HEADER]?.toString();
      const context: CallContext = { ...access, sessionId, requestId: request.id };
      const cancel = cancelSchema.safeParse(request.body);
      if (cancel.success && sessionId) {
        openCalls.cancel({ credentialId, mcp: targetKey(access), sessionId, callId: cancel.data.params.requestId });
      }
      reply.hijack();
      const raw = Object.assign(request.raw, {
        auth: { token: '', clientId: credentialId, scopes: [], extra: { ...context } },
      });
      reply.raw.setHeader('x-request-id', request.id);
      await nodeHandler(raw, reply.raw, request.body);
    },
  });

  /** Builds a per-request MCP server that lists and calls only tools the credential may use. */
  function createServer(context: CallContext): Server {
    const server = new Server({ name: context.mcp, version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler('tools/list', () =>
      withProblem(context, async () => ({
        tools: findMcp(context).tools.filter(({ name }) => context.allows(name)) as never,
      })),
    );
    server.setRequestHandler('tools/call', ({ params }, { mcpReq }) => {
      const { progressToken } = mcpReq._meta ?? {};
      const open =
        context.sessionId === undefined
          ? undefined
          : openCalls.add({
              credentialId: context.credentialId,
              mcp: targetKey(context),
              sessionId: context.sessionId,
              callId: mcpReq.id,
            });
      return withProblem(context, () =>
        callTool(
          context,
          params.name,
          params.arguments ?? {},
          open ? AbortSignal.any([mcpReq.signal, open.signal]) : mcpReq.signal,
          (progress) => {
            if (progressToken === undefined) {
              return;
            }
            mcpReq
              .notify({ method: 'notifications/progress', params: { ...progress, progressToken } })
              .catch((error: unknown) => {
                logger.debug(
                  { event: mcpEndpointLogEvents.progressNotSent.event, requestId: context.requestId, error },
                  mcpEndpointLogEvents.progressNotSent.message,
                );
              });
          },
        ),
      ).finally(() => open?.remove()) as never;
    });
    return server;
  }

  /** Returns the Relay's MCP report, throwing when the Relay or MCP is unavailable. */
  function findMcp({ relayId, mcp }: McpTarget): McpSummary {
    if (!relays.isOnline(relayId)) {
      throw relayErrors.offline(relayId);
    }
    const summary = relays.mcps(relayId).find(({ name }) => name === mcp);
    if (!summary) {
      throw mcpEndpointErrors.mcpNotFound(relayId, mcp);
    }
    if (summary.status === 'offline') {
      throw mcpEndpointErrors.mcpOffline(mcp);
    }
    return summary;
  }

  /** The answer is the same for a blocked and an unknown tool, so a client cannot find out which tools exist (BE-19). */
  function checkTool(context: CallContext, tool: string): void {
    const { tools } = findMcp(context);
    if (!context.allows(tool) || !tools.some(({ name }) => name === tool)) {
      throw mcpEndpointErrors.toolNotFound(context.mcp, tool);
    }
  }

  /** Checks tool access, dispatches allowed calls through the Relay, and attempts to record the outcome. */
  async function callTool(
    context: CallContext,
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    onProgress: Parameters<RelayConnections['callTool']>[0]['onProgress'],
  ): Promise<ToolResult> {
    const { requestId, relayId, mcp, credentialId, credentialName, clientId, logInputs } = context;
    const log = { requestId, relayId, mcp, tool: tool.slice(0, MAX_LOG_TOOL_NAME_CHARS), credentialId };
    const started = performance.now();
    /** Returns elapsed call time rounded to milliseconds. */
    const durationMs = (): number => Math.round(performance.now() - started);
    const time = new Date().toISOString();
    /** Records the call outcome without letting activity or audit storage failures change the result. */
    const record = async (result: AuditToolCall['result'], code: string | null): Promise<void> => {
      const duration = durationMs();
      try {
        activity?.record({
          time,
          userEmail: context.userEmail,
          credentialId,
          credentialName,
          credentialType: context.credentialType,
          mcpId: context.mcpId,
          mcp,
          tool: log.tool,
          result,
          code,
          durationMs: duration,
          requestId,
        });
      } catch (error) {
        logger.error(
          { event: mcpEndpointLogEvents.activitySaveFailed.event, requestId, error },
          mcpEndpointLogEvents.activitySaveFailed.message,
        );
      }
      try {
        await audit.record({
          time,
          message: auditFileLogEvents.toolCalled.message,
          ...log,
          credentialName,
          clientId,
          result,
          code,
          durationMs: duration,
          ...(logInputs && { inputs: args }),
        });
      } catch (error) {
        logger.error(
          { event: mcpEndpointLogEvents.toolAuditFailed.event, requestId, error },
          mcpEndpointLogEvents.toolAuditFailed.message,
        );
      }
    };
    logger.info({ event: toolCallLogEvents.started.event, ...log }, toolCallLogEvents.started.message);
    try {
      checkTool(context, tool);
      const result = await relays.callTool({ requestId, relayId, mcp, tool, arguments: args, signal, onProgress });
      logger.info(
        { event: toolCallLogEvents.finished.event, ...log, failed: result.isError ?? false, durationMs: durationMs() },
        toolCallLogEvents.finished.message,
      );
      await record(result.isError ? 'failed' : 'success', null);
      return result;
    } catch (error) {
      const code = error instanceof CallError ? error.code : callErrorCodes.internalError;
      logger[code === callErrorCodes.cancelled ? 'info' : 'error'](
        {
          event: toolCallLogEvents.failed.event,
          ...log,
          code,
          error: tool.length === log.tool.length ? error : longToolErrorForLog(error, tool, log.tool),
          durationMs: durationMs(),
        },
        toolCallLogEvents.failed.message,
      );
      const denied = code === callErrorCodes.toolNotFound && !context.allows(tool);
      await record(denied ? 'denied' : code === callErrorCodes.cancelled ? 'cancelled' : 'failed', code);
      throw error;
    }
  }
}

interface ToolErrorLog {
  type: string;
  message: string;
  stack: string | undefined;
  code?: string;
}

/** Keeps the exact error on the wire but never logs a long tool name from its message or stack. */
function longToolErrorForLog(error: unknown, tool: string, shortName: string): ToolErrorLog | undefined {
  if (!(error instanceof Error)) {
    return undefined;
  }
  return {
    type: error.constructor.name,
    message: error.message.replaceAll(tool, () => shortName),
    stack: error.stack?.replaceAll(tool, () => shortName),
    ...(error instanceof CallError && { code: error.code }),
  };
}

/** Gives the client a stable code and the `requestId`, because many clients show only the message. */
async function withProblem<T>({ requestId }: CallContext, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const { code, message } = error instanceof CallError ? error : mcpEndpointErrors.unexpectedCallFailure();
    throw mcpEndpointErrors.toolCallProtocolFailure(code, message, requestId);
  }
}

/** Builds the Relay-scoped MCP identifier used to track and cancel calls. */
function targetKey({ relayId, mcp }: McpTarget): string {
  return `${relayId}/${mcp}`;
}
