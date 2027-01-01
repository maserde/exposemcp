import { httpErrors } from '@exposemcp/hub/http/http-errors.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { accessErrorMessages } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';

export const groupLabelError = 'Use 1 to 100 characters without control characters.';

export const mcpToolGroupErrors = {
  /** A live address cannot be changed in the same request that disables it. */
  linkEnabled: (): HttpProblem =>
    new HttpProblem(409, 'link_enabled', 'Disable the link first before changing its slug.'),

  /** Two group members would publish tools under the same prefix. */
  prefixNotUnique: (prefix: string): HttpProblem =>
    new HttpProblem(
      409,
      'prefix_not_unique',
      `The prefix "${prefix}" is used by more than one MCP. Choose another prefix.`,
    ),

  /** Prefix changes may address only members of the resulting group. */
  notInGroup: (id: string): HttpProblem =>
    httpErrors.invalidFields([{ field: 'prefixes', message: `The MCP "${id}" is not in this group.` }]),

  /** An MCP tool group already uses this name. */
  alreadyExists: (name: string | undefined): HttpProblem =>
    new HttpProblem(409, 'mcp_tool_group_exists', `An MCP tool group named "${name}" already exists.`),
  /** No MCP tool group has this ID. */
  mcpToolGroupNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'mcp_tool_group_not_found', accessErrorMessages.mcpToolGroupNotFound(id)),
};
