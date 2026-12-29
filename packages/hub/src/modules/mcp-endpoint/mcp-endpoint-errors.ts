import { httpProblemCodes } from '@exposemcp/hub/http/http-constants.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { OAUTH_SCOPES } from '@exposemcp/hub/modules/oauth/oauth-constants.ts';
import { CallError, type CallErrorCode, callErrorCodes } from '@exposemcp/shared';
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { RESOURCE_METADATA_PATH } from './mcp-endpoint-constants.ts';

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

export const mcpAuthorizationErrors = {
  /** Keeps the grant retryable when the provider cannot confirm the current address. */
  identityUnavailable: (): HttpProblem =>
    new HttpProblem(503, 'integration_unavailable', 'The login provider is unavailable. Try again later.'),

  /** The Hub owner has not approved this client. */
  clientNotApproved: (id: string): HttpProblem =>
    new HttpProblem(403, 'client_not_approved', `The owner of the Hub must approve this client first (${id}).`),
  /** The pending-client limit was reached. */
  tooManyPendingClients: (): HttpProblem =>
    new HttpProblem(
      403,
      'too_many_pending_clients',
      'Too many clients wait for approval. The owner of the Hub must approve or remove some first.',
    ),
  /** Challenges for a valid credential and tells the MCP client where to log in via the RFC 9728 resource metadata header. */
  credentialRequired: (hostname: string | null): HttpProblem =>
    new HttpProblem(401, httpProblemCodes.unauthenticated, 'A valid credential is needed.', {
      headers: {
        'www-authenticate': `Bearer error="invalid_token", error_description="Login needed", resource_metadata="https://${hostname}${RESOURCE_METADATA_PATH}/mcp", scope="${OAUTH_SCOPES.join(' ')}"`,
      },
    }),
};
