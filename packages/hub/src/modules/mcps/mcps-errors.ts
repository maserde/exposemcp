import { type FieldError, HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { accessErrorMessages } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';

export const mcpErrors = {
  /** The Relay still offers this MCP. */
  mcpInUse: (managed: boolean): HttpProblem =>
    new HttpProblem(
      409,
      'mcp_in_use',
      managed
        ? 'The Relay still offers this MCP. Run hub mcps uninstall first, or hide it.'
        : 'The Relay still offers this MCP. Remove it from mcp.json first, or hide it.',
    ),
  /** The Relay currently refuses management of this entry. */
  managementNotAllowed: (): HttpProblem =>
    new HttpProblem(409, 'relay_management_not_allowed', 'This Relay does not allow management of this MCP.'),
  /** The name is already reserved on the Hub or Relay. */
  mcpNameTaken: (): HttpProblem => new HttpProblem(409, 'mcp_name_taken', 'This Relay already uses this MCP name.'),
  /** The configuration is stale or another change is still running. */
  configurationChanged: (): HttpProblem =>
    new HttpProblem(
      409,
      'resource_changed',
      'The configuration changed or another change is running. Read it again before trying.',
    ),
  /** The Relay no longer offers the named MCP. */
  configurationNotFound: (): HttpProblem => new HttpProblem(404, 'mcp_not_found', 'The Relay no longer has this MCP.'),
  /** The submitted configuration was not accepted. */
  invalidConfiguration: (errors?: FieldError[]): HttpProblem =>
    new HttpProblem(
      422,
      'validation_failed',
      'One or more configuration fields are not valid.',
      errors ? { errors } : {},
    ),
  /** A supplied envelope cannot be opened for this Relay and MCP. */
  secretNotReadable: (): HttpProblem =>
    new HttpProblem(422, 'secret_not_readable', 'Read the Relay key again and repeat.'),
  /** Required secrets were not provided. */
  secretsMissing: (names: string[]): HttpProblem =>
    new HttpProblem(422, 'validation_failed', 'Provide the missing secrets.', {
      errors: [{ field: 'secrets', message: `Missing secrets: ${names.join(', ')}.` }],
    }),
  /** The Relay did not commit the operation. */
  relayChangeFailed: (): HttpProblem =>
    new HttpProblem(
      502,
      'relay_change_failed',
      'The MCP configuration was not changed. Check the Relay logs with the request ID.',
    ),

  /** No tool has this ID. */
  toolNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'tool_not_found', `There is no tool with the ID "${id}".`),
  /** An MCP already uses this hostname. */
  hostnameTaken: (hostname: string): HttpProblem =>
    new HttpProblem(409, 'hostname_taken', `The hostname "${hostname}" is already in use. Choose another one.`),
  /** No MCP has this ID. */
  mcpNotFound: (id: string): HttpProblem => new HttpProblem(404, 'mcp_not_found', accessErrorMessages.mcpNotFound(id)),
};
