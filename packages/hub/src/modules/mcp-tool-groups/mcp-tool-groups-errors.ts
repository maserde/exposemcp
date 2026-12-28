import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { accessErrorMessages } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';

export const mcpToolGroupErrors = {
  /** An MCP tool group already uses this name. */
  alreadyExists: (name: string | undefined): HttpProblem =>
    new HttpProblem(409, 'mcp_tool_group_exists', `An MCP tool group named "${name}" already exists.`),
  /** No MCP tool group has this ID. */
  mcpToolGroupNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'mcp_tool_group_not_found', accessErrorMessages.mcpToolGroupNotFound(id)),
};
