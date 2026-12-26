import { CallError, callErrorCodes } from '@exposemcp/shared';
import { SdkError, SdkErrorCode, SdkHttpError } from '@modelcontextprotocol/client';
import { mcpDiagnosticMessages } from './mcp-constants.ts';

export const mcpErrors = {
  /** No MCP with that name is registered. */
  mcpNotFound: (mcp: string): CallError =>
    new CallError(callErrorCodes.mcpNotFound, `This Relay has no MCP named "${mcp}".`),
  /** The MCP tool call was cancelled. */
  callCancelled: (cause: unknown): CallError =>
    new CallError(callErrorCodes.cancelled, 'MCP tool call was cancelled.', { cause }),
  /** The MCP has no active session. */
  mcpOffline: (): SdkError => new SdkError(SdkErrorCode.NotConnected, 'The MCP is offline.'),
  /** The MCP connection is unavailable. */
  connectionUnavailable: (cause: unknown): CallError =>
    new CallError(callErrorCodes.mcpUnavailable, 'MCP connection is unavailable.', { cause }),
  /** The MCP did not connect before the deadline. */
  connectionTimedOut: (): SdkError => new SdkError(SdkErrorCode.RequestTimeout, 'MCP connection timed out.'),
  /** The MCP tool call failed at the protocol level. */
  callProtocolFailure: (cause: unknown): CallError =>
    new CallError(callErrorCodes.internalError, 'MCP tool call failed at the protocol level.', { cause }),
  /** The MCP endpoint rejected the HTTP request. */
  endpointRejectedRequest: (status: number): SdkHttpError =>
    new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, mcpDiagnosticMessages.httpStatus(status), {
      status,
    }),
  /** The Relay closed the MCP connection. */
  relayClosedConnection: (): SdkError =>
    new SdkError(SdkErrorCode.ConnectionClosed, 'The Relay closed the MCP connection.', undefined, {
      cause: undefined,
    }),
  /** The MCP transport closed. */
  transportClosed: (): SdkError =>
    new SdkError(SdkErrorCode.ConnectionClosed, 'MCP transport closed.', undefined, { cause: undefined }),
  /** The MCP process stopped. */
  processStopped: (): SdkError =>
    new SdkError(SdkErrorCode.ConnectionClosed, 'The MCP process stopped.', undefined, { cause: undefined }),
  /** The MCP session ended. */
  sessionEnded: (): SdkError =>
    new SdkError(SdkErrorCode.ConnectionClosed, 'MCP session ended.', undefined, { cause: undefined }),
  /** The MCP tool-change stream closed. */
  toolChangeStreamClosed: (): SdkError =>
    new SdkError(SdkErrorCode.ConnectionClosed, 'MCP tool-change stream closed.', undefined, { cause: undefined }),
  /** The response stream failed during a tool call. */
  toolResponseStreamFailed: (cause: unknown): SdkError =>
    new SdkError(SdkErrorCode.ConnectionClosed, 'MCP tool response stream failed.', undefined, { cause }),
};
