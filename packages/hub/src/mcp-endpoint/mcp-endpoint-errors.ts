import { CallError, type CallErrorCode, callErrorCodes } from '@exposemcp/shared';
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';

export const mcpEndpointErrors = {
  /** The Relay has no MCP with the requested name. */
  mcpNotFound: (relayId: string, mcp: string): CallError =>
    new CallError(callErrorCodes.mcpNotFound, `The Relay ${relayId} has no MCP named "${mcp}".`),
  /** The requested MCP is offline. */
  mcpOffline: (mcp: string): CallError => new CallError(callErrorCodes.mcpUnavailable, `The MCP "${mcp}" is offline.`),
  /** The tool is not visible on this MCP. */
  toolNotFound: (mcp: string, tool: string): CallError =>
    new CallError(callErrorCodes.toolNotFound, `The MCP "${mcp}" has no tool named "${tool}".`),
  /** The call failed without a known platform error. */
  unexpectedCallFailure: (): CallError => new CallError(callErrorCodes.internalError, 'Something went wrong.'),
  /** The platform error must be returned as an MCP protocol error. */
  toolCallProtocolFailure: (code: CallErrorCode, message: string, requestId: string): ProtocolError =>
    new ProtocolError(
      code === callErrorCodes.toolNotFound ? ProtocolErrorCode.InvalidParams : ProtocolErrorCode.InternalError,
      `${message} (${code}, requestId ${requestId})`,
      { code, requestId },
    ),
};
