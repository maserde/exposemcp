import { httpErrors } from '@exposemcp/hub/http/http-errors.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import type { McpAccess } from './access-grant-repository.ts';

export const accessErrorMessages = {
  /** Describes a missing MCP in a problem or a field error. */
  mcpNotFound: (id: string): string => `There is no MCP with the ID "${id}".`,
  /** Describes a missing MCP tool group in a problem or a field error. */
  mcpToolGroupNotFound: (id: string): string => `There is no MCP tool group with the ID "${id}".`,
};

export const accessGrantErrors = {
  /** The requested grant includes MCP access the caller does not hold. */
  accessNotHeld: (missing: McpAccess[]): HttpProblem => {
    const grants = missing.map(
      ({ mcpId, toolIds, includeFutureTools }) =>
        `${mcpId}${toolIds.length ? ` (tools: ${toolIds.join(', ')})` : ''}${includeFutureTools ? ' (includeFutureTools)' : ''}`,
    );
    return new HttpProblem(403, 'access_not_held', `You do not hold access to: ${grants.join('; ')}.`);
  },
  /** The access list no longer matches the snapshot on which the change is based. */
  resourceChanged: (): HttpProblem =>
    new HttpProblem(409, 'resource_changed', 'Access changed since it was read. Read it again and try again.'),
  /** The listed user needs at least one grant. */
  accessRequired: (): HttpProblem =>
    httpErrors.invalidFields([{ field: 'access', message: 'Choose at least one MCP or MCP tool group.' }]),
  /** The access list refers to an unknown group. */
  unknownMcpToolGroup: (id: string): HttpProblem =>
    httpErrors.invalidFields([{ field: 'mcpToolGroupIds', message: accessErrorMessages.mcpToolGroupNotFound(id) }]),
  /** The MCP has no known allowed tools. */
  noKnownTools: (field: string, mcpName: string): HttpProblem =>
    httpErrors.invalidFields([
      {
        field,
        message: `The MCP "${mcpName}" has no known tools yet. Wait until it is online, or also allow future tools.`,
      },
    ]),
  /** The access list refers to an unknown tool. */
  unknownTool: (field: string, toolId: string): HttpProblem =>
    httpErrors.invalidFields([{ field, message: `The MCP has no tool with the ID "${toolId}".` }]),
  /** The access list refers to an unknown MCP. */
  unknownMcp: (field: string, mcpId: string): HttpProblem =>
    httpErrors.invalidFields([{ field, message: accessErrorMessages.mcpNotFound(mcpId) }]),
  /** The access list repeats an MCP. */
  duplicateMcp: (field: string): HttpProblem =>
    httpErrors.invalidFields([{ field, message: 'Contains the same MCP more than once.' }]),
};
