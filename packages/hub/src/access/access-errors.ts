import { httpProblemCodes } from '../http/http-constants.ts';
import { httpErrors } from '../http/http-errors.ts';
import { HttpProblem } from '../http/problem.ts';
import { OAUTH_SCOPES, RESOURCE_METADATA_PATH } from './access-constants.ts';

const accessErrorMessages = {
  /** Describes a missing MCP in a problem or a field error. */
  mcpNotFound: (id: string): string => `There is no MCP with the ID "${id}".`,
  /** Describes a missing access group in a problem or a field error. */
  accessGroupNotFound: (id: string): string => `There is no access group with the ID "${id}".`,
};

export const accessGroupErrors = {
  /** An access group already uses this name. */
  alreadyExists: (name: string | undefined): HttpProblem =>
    new HttpProblem(409, 'access_group_exists', `An access group named "${name}" already exists.`),
  /** No access group has this ID. */
  accessGroupNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'access_group_not_found', accessErrorMessages.accessGroupNotFound(id)),
};

export const mcpAccessErrors = {
  /** The access list no longer matches the snapshot on which the change is based. */
  resourceChanged: (): HttpProblem =>
    new HttpProblem(409, 'resource_changed', 'Access changed since it was read. Read it again and try again.'),
  /** Old and new access options cannot be combined. */
  conflictingAccessOptions: (): HttpProblem =>
    httpErrors.invalidFields([{ field: 'access', message: 'Use either mcpIds or access, not both.' }]),
  /** The listed user needs at least one grant. */
  accessRequired: (): HttpProblem =>
    httpErrors.invalidFields([{ field: 'access', message: 'Choose at least one MCP or access group.' }]),
  /** The Hub owner cannot be listed as a user. */
  ownerCannotBeListed: (): HttpProblem =>
    httpErrors.invalidFields([
      { field: 'email', message: 'This is the owner. Use the auto-approval of the owner instead.' },
    ]),
  /** The access list refers to an unknown group. */
  unknownAccessGroup: (id: string): HttpProblem =>
    httpErrors.invalidFields([{ field: 'accessGroupIds', message: accessErrorMessages.accessGroupNotFound(id) }]),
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
  /** Denies access to this MCP without revealing the source of the grants. */
  credentialAccessDenied: (): HttpProblem =>
    new HttpProblem(403, 'access_denied', 'This credential has no access to this MCP.'),
  /** The owner has not logged in yet. */
  ownerLoginNeeded: (): HttpProblem =>
    new HttpProblem(409, 'owner_login_needed', 'The owner must log in to the Hub once before this.'),
};

export const credentialErrors = {
  /** The requested API key expiration is not in the future. */
  expirationMustBeFuture: (): HttpProblem =>
    httpErrors.invalidFields([{ field: 'expiresAt', message: 'Must be in the future.' }]),
  /** The client app has a redirect address that prevents remembering it. */
  cannotRememberApp: (): HttpProblem =>
    httpErrors.invalidFields([
      {
        field: 'rememberApp',
        message: 'Works only for apps whose redirect addresses are all public https:// addresses.',
      },
    ]),
  /** A revoked API key cannot be reactivated. */
  apiKeyRevoked: (): HttpProblem =>
    new HttpProblem(409, 'api_key_revoked', 'A revoked API key cannot be used again. Create a new one.'),
  /** No credential has this ID. */
  credentialNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'credential_not_found', `There is no credential with the ID "${id}".`),
  /** The listed user owns the access of this client. */
  clientFollowsUser: (): HttpProblem =>
    new HttpProblem(409, 'client_follows_user', 'Change the access of the listed user instead.'),
};

export const ownClientErrors = {
  /** The client is not connected or does not belong to the signed-in person. */
  notFound: (): HttpProblem => new HttpProblem(404, 'client_not_found', 'There is no connected client with this ID.'),
  /** A block by the owner must not be replaced by a self-disconnect. */
  blocked: (): HttpProblem => new HttpProblem(409, 'client_blocked', 'The Hub owner blocked this client.'),
};

export const userErrors = {
  /** This email is already on the user list. */
  alreadyExists: (email: string): HttpProblem =>
    new HttpProblem(409, 'user_exists', `"${email}" is already on the list.`),
  /** A linked person can already sign in and needs no invitation. */
  invitationNotNeeded: (): HttpProblem =>
    new HttpProblem(
      409,
      'invitation_not_needed',
      'This user is already linked to a WorkOS account and does not need an invitation.',
    ),
  /** No user has this ID. */
  userNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'user_not_found', `There is no user with the ID "${id}".`),
};
