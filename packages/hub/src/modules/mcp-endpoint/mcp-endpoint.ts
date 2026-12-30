import { randomUUID } from 'node:crypto';
import { auditFileLogEvents } from '@exposemcp/hub/audit/audit-constants.ts';
import type { AuditLog, AuditToolCall } from '@exposemcp/hub/audit/audit-log.ts';
import { MCP_PATH } from '@exposemcp/hub/http/mcp-address.ts';
import type { ActivityStore } from '@exposemcp/hub/modules/activity/activity-store.ts';
import type { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import {
  CallError,
  callErrorCodes,
  MAX_LOG_TOOL_NAME_CHARS,
  type ToolResult,
  toolCallLogEvents,
} from '@exposemcp/shared';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { McpHandlerRequestOptions } from '@modelcontextprotocol/server';
import { createMcpHandler, isLegacyRequest, Server } from '@modelcontextprotocol/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import { checkedRelay, listTools, resolveTool, type ToolAccess } from './endpoint-tools.ts';
import { mcpEndpointLogEvents, SESSION_HEADER } from './mcp-endpoint-constants.ts';
import { mcpEndpointErrors } from './mcp-endpoint-errors.ts';
import { OpenCalls } from './open-calls.ts';

const cancelSchema = z.object({
  method: z.literal('notifications/cancelled'),
  params: z.object({ requestId: z.union([z.string(), z.number()]) }),
});

/** Carries only the resolved address, grants and safe credential metadata. */
export type CallAccess = ToolAccess & {
  credentialId: string;
  credentialName: string;
  credentialType: 'oauth_grant' | 'api_key';
  userEmail: string | null;
  /** Null for an API key. */
  clientId: string | null;
};

export interface McpEndpointOptions {
  relays: RelayConnections;
  /** Finds the MCP and checks the credential of a request, or throws an `HttpProblem`. */
  authorize: (request: FastifyRequest) => Promise<CallAccess>;
  audit: Pick<AuditLog, 'record'>;
  activity: Pick<ActivityStore, 'record'> | undefined;
  logger: Logger;
}

/** What the SDK passes from the HTTP request to the MCP handlers. It never contains the credential itself. */
type CallContext = CallAccess & {
  requestId: string;
  sessionId: string | undefined;
};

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
    const title = 'label' in context ? context.label : null;
    const information = { name: context.mcp, version: '1.0.0', ...(title && { title }) };
    const server = new Server(information, { capabilities: { tools: {} } });

    server.setRequestHandler('tools/list', () =>
      withProblem(context, async () => ({
        tools: listTools(context, relays) as never,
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

  /** Checks tool access, dispatches allowed calls through the Relay, and attempts to record the outcome. */
  async function callTool(
    context: CallContext,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    onProgress: Parameters<RelayConnections['callTool']>[0]['onProgress'],
  ): Promise<ToolResult> {
    const { requestId } = context;
    const target = resolveTool(context, name);
    const { mcp, tool } = target;
    const log = callFacts(context, target);
    const started = performance.now();
    const time = new Date().toISOString();

    /** Returns elapsed call time rounded to milliseconds. */
    const durationMs = (): number => Math.round(performance.now() - started);

    /** Keeps inputs out of the application log and activity store. */
    const record = (result: AuditToolCall['result'], code: string | null): Promise<void> =>
      recordCall(
        context,
        { ...log, time, result, code, durationMs: durationMs() },
        target.logInputs ? args : undefined,
      );

    logger.info({ event: toolCallLogEvents.started.event, ...log }, toolCallLogEvents.started.message);

    try {
      const relayId = checkedRelay(context, name, target, relays);
      const result = await relays.callTool({ requestId, relayId, mcp, tool, arguments: args, signal, onProgress });
      logger.info(
        { event: toolCallLogEvents.finished.event, ...log, failed: result.isError ?? false, durationMs: durationMs() },
        toolCallLogEvents.finished.message,
      );
      await record(result.isError ? 'failed' : 'success', null);

      return result;
    } catch (error) {
      const code = error instanceof CallError ? error.code : callErrorCodes.internalError;
      const denied = code === callErrorCodes.toolNotFound && !target.allowed;
      const failure = code === callErrorCodes.cancelled ? 'cancelled' : 'failed';
      const outcome = denied ? 'denied' : failure;

      logger[code === callErrorCodes.cancelled ? 'info' : 'error'](
        {
          event: toolCallLogEvents.failed.event,
          ...log,
          ...('members' in context && { outcome }),
          code,
          error: tool.length === log.tool.length ? error : longToolErrorForLog(error, tool, log.tool),
          durationMs: durationMs(),
        },
        toolCallLogEvents.failed.message,
      );

      await record(outcome, code);

      throw error;
    }
  }

  /** Isolates activity and audit failures so neither storage destination changes the call outcome. */
  async function recordCall(
    context: CallContext,
    outcome: CallOutcome,
    inputs: AuditToolCall['inputs'],
  ): Promise<void> {
    const { credentialName, userEmail, credentialType, clientId, requestId } = context;
    const { relayId, ...facts } = outcome;
    try {
      activity?.record({ ...facts, userEmail, credentialName, credentialType });
    } catch (error) {
      logger.error(
        { event: mcpEndpointLogEvents.activitySaveFailed.event, requestId, error },
        mcpEndpointLogEvents.activitySaveFailed.message,
      );
    }

    try {
      await audit.record({
        ...facts,
        relayId,
        message: auditFileLogEvents.toolCalled.message,
        credentialName,
        clientId,
        ...(inputs && { inputs }),
      });
    } catch (error) {
      logger.error(
        { event: mcpEndpointLogEvents.toolAuditFailed.event, requestId, error },
        mcpEndpointLogEvents.toolAuditFailed.message,
      );
    }
  }
}

type CallOutcome = Omit<AuditToolCall, 'message' | 'credentialName' | 'clientId' | 'inputs'>;
type CallFacts = Omit<CallOutcome, 'time' | 'result' | 'code' | 'durationMs'>;

/** Selects only safe identifiers for all three call logs. */
function callFacts(context: CallContext, target: ReturnType<typeof resolveTool>): CallFacts {
  return {
    requestId: context.requestId,
    credentialId: context.credentialId,
    relayId: target.relayId,
    mcpId: target.mcpId,
    mcp: target.mcp,
    mcpToolGroupId: 'members' in context ? context.mcpId : null,
    mcpToolGroup: 'members' in context ? context.mcp : null,
    tool: target.tool.slice(0, MAX_LOG_TOOL_NAME_CHARS),
  };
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

/** Separates group links and single addresses even when both route to the same Relay. */
function targetKey(access: CallAccess): string {
  if ('members' in access) {
    return JSON.stringify(['group', access.mcpId, access.hostname]);
  }

  return JSON.stringify(['mcp', access.relayId, access.mcp]);
}
