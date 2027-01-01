import { AUTO_APPROVAL_EXPLANATION } from './cli-constants.ts';

interface NamedMatch {
  id: string;
}

export const cliErrors = {
  /** Rejects options for two different transports in one command. */
  mixedMcpTransports: (): Error => new Error('Use either URL options or command options, not both.'),
  /** Requires a program when the previous command is not available. */
  hiddenMcpCommandRequired: (): Error => new Error('Give --command to replace a hidden or new command entry.'),
  /** Requires an assignment with a normal environment variable name. */
  invalidMcpEnvironment: (): Error => new Error('Use --env "NAME=value" with a valid variable name.'),

  /** Requires a verified public key before any secret is requested. */
  relayEncryptionKeyRequired: (): Error =>
    new Error('This Relay has no verified encryption key. Connect it and try again.'),
  /** Refuses a missing value without printing what was entered. */
  mcpSecretRequired: (): Error => new Error('Give a non-empty value for each secret.'),
  /** Refuses rotating a name not used by the proposed configuration. */
  unknownMcpSecret: (): Error => new Error('Use --secret only for a referenced secret in this MCP.'),

  /** Requires a supported URL MCP transport. */
  invalidMcpTransport: (): Error => new Error('Use http or sse for --type.'),
  /** Requires the separator that identifies a header name and value. */
  invalidMcpHeader: (): Error => new Error('Use --header "Name: value".'),
  /** Requires a replacement address when the old one is hidden. */
  hiddenMcpAddressRequired: (): Error =>
    new Error('This entry was written on the Relay. Give --url. The old headers will be replaced.'),
  /** Requires an explicit change option for an edit. */
  mcpEditRequired: (): Error =>
    new Error('Give a URL, command, header, argument, environment, or secret option to edit the MCP.'),

  /** The setup input failed schema validation. */
  invalidSetupInput: (details: string): Error => new Error(details),
  /** The Hub already has an identity key. */
  hubIdentityAlreadyExists: (): Error =>
    new Error(
      'The Hub still has its key. For a planned change, use "hub identity rotate". If the key was stolen, do not rotate it: move hub-identity.json out of the data folder, and run this command again.',
    ),
  /** The owner API returned a failed response. */
  ownerRequestFailed: (detail: unknown, fields: string, code: unknown, requestId: unknown): Error =>
    new Error(`${detail}${fields} (${code}, requestId ${requestId})`),
  /** The local Hub socket could not be reached. */
  ownerSocketUnreachable: (cause: unknown): Error =>
    new Error('The Hub is not running. Look at its logs with "docker compose logs hub".', { cause }),
  /** The MCP exposure action is missing or invalid. */
  mcpExposureActionRequired: (): Error => new Error('Add "on" or "off" after the name of the MCP.'),
  /** The API key lifetime is outside the allowed range. */
  invalidKeyDays: (): Error => new Error('--days must be a number from 1 to 3650.'),
  /** The auto-approval action is not recognized. */
  invalidAutoApprovalAction: (): Error =>
    new Error('Use "on" or "off", or nothing. Auto-approval is always on, so this command only shows it.'),
  /** The old switch cannot turn auto-approval off or limit it to some MCPs. Nothing was changed. */
  autoApprovalCannotChange: (): Error =>
    new Error(
      `Auto-approval cannot be turned off or limited to some MCPs. Nothing was changed.\n${AUTO_APPROVAL_EXPLANATION}`,
    ),
  /** A listed user controls the client's access. */
  clientFollowsUser: (): Error => new Error('This client follows a user. Change its access with "hub users allow".'),
  /** A required CLI argument is missing. */
  requiredArgument: (name: string): Error => new Error(`Add ${name}. Run "hub --help" for examples.`),
  /** No resource has the requested name. */
  namedItemNotFound: (kind: string, wanted: string): Error => new Error(`There is no ${kind} named "${wanted}".`),
  /** Several resources have the requested name. */
  ambiguousItemName: (wanted: string, matches: readonly NamedMatch[]): Error =>
    new Error(`Several have the name "${wanted}". Use one of the IDs: ${matches.map(({ id }) => id).join(', ')}`),
  /** The activity time filter has an invalid format. */
  invalidActivityTime: (option: string): Error =>
    new Error(`Use a period like 30m, a UTC date, or an ISO time with --${option}.`),
  /** The client and key options are mutually exclusive. */
  clientAndKeyConflict: (): Error => new Error('Use either --client or --key, not both.'),
  /** Activity only accepts one MCP filter. */
  tooManyActivityMcps: (): Error => new Error('Use at most one --mcp for activity.'),
  /** The activity limit is outside the allowed integer range. */
  invalidActivityLimit: (): Error => new Error('--limit must be a whole number from 1 to 1000.'),
  /** The activity result filter is not recognized. */
  invalidActivityResult: (): Error => new Error('--result must be success, failed, denied, or cancelled.'),
  /** Selecting tools requires an MCP. */
  toolNeedsMcp: (): Error => new Error('--tool needs --mcp.'),
  /** Allowing future tools requires an MCP. */
  futureToolsNeedMcp: (): Error => new Error('--future-tools needs --mcp.'),
  /** An MCP or group is required. */
  mcpOrGroupRequired: (): Error =>
    new Error('Add at least one MCP with --mcp <mcp> or one MCP tool group with --mcp-tool-group <group>.'),
  /** Selecting tools requires exactly one MCP. */
  toolNeedsOneMcp: (): Error => new Error('--tool works only with one --mcp.'),
  /** An assignment requires exactly one user or key option. */
  userOrKeyRequired: (): Error => new Error('Use exactly one of --user <email> or --key <key>.'),
  /** At least one MCP option is required. */
  mcpOptionRequired: (): Error => new Error('Add at least one MCP with --mcp <mcp>.'),
  /** A new role needs at least one action. */
  roleActionRequired: (): Error => new Error('Add at least one action with --action <action>.'),
  /** The action does not exist in the Hub action catalog. */
  unknownRoleAction: (action: string, valid: string): Error =>
    new Error(`Unknown action "${action}". Valid actions: ${valid}.`),
  /** No change was requested for this role. */
  roleChangeRequired: (): Error => new Error('Give --name or at least one --action to change the role.'),
  /** Assignment and removal are mutually exclusive. */
  roleOrNoneRequired: (): Error => new Error('Use exactly one of --role <role> or --none.'),
  /** The MCP is not in the selected MCP tool group. */
  mcpNotInGroup: (mcpName: string, groupName: string): Error =>
    new Error(`The MCP "${mcpName}" is not in the MCP tool group "${groupName}".`),
  /** A prefix option does not name an MCP and a prefix. */
  invalidGroupPrefix: (): Error =>
    new Error(
      'Use --prefix "<mcp>=<prefix>", for example --prefix grafana=gf. Leave the prefix empty to use the MCP name.',
    ),
};
