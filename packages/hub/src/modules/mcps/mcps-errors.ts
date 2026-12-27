import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { accessErrorMessages } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';

export const mcpErrors = {
  /** The Relay still offers this MCP. */
  mcpInUse: (): HttpProblem =>
    new HttpProblem(409, 'mcp_in_use', 'The Relay still offers this MCP. Remove it from mcp.json first, or hide it.'),
  /** No tool has this ID. */
  toolNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'tool_not_found', `There is no tool with the ID "${id}".`),
  /** An MCP already uses this hostname. */
  hostnameTaken: (hostname: string): HttpProblem =>
    new HttpProblem(409, 'hostname_taken', `The hostname "${hostname}" is already in use. Choose another one.`),
  /** No MCP has this ID. */
  mcpNotFound: (id: string): HttpProblem => new HttpProblem(404, 'mcp_not_found', accessErrorMessages.mcpNotFound(id)),
};
