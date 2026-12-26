import type { LogEvent } from '@exposemcp/shared';

/** Requests offline access so clients can renew access without another login. */
export const OAUTH_SCOPES = ['openid', 'profile', 'email', 'offline_access'];
export const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';

const accessGroupChangeMessage = 'Changed an access group';

const credentialChangeMessage = 'Changed a credential';

const listedUserChangeMessage = 'Changed a listed user and their access';

export const accessAuditEvents = { clientAdmitted: 'client_admitted' } as const;

export const accessLogEvents = {
  userRemoved: { event: 'user_removed', message: 'Removed a user and blocked all their clients' },
  autoApprovalOn: { event: 'auto_approval_on', message: 'New client apps of the owner get access without waiting' },
  autoApprovalOff: { event: 'auto_approval_off', message: 'New client apps must wait for approval' },
  clientNotAdmitted: {
    event: 'client_not_admitted',
    message: 'A client app must wait, because the MCP has no known tools yet',
  },
  clientAdmitted: { event: accessAuditEvents.clientAdmitted, message: 'A client app got access through auto-approval' },
  clientNeedsApproval: { event: 'client_needs_approval', message: 'A new client waits for approval' },
  credentialLastUsedFailed: {
    event: 'credential_last_used_failed',
    message: 'Could not save when the credential was last used',
  },
  clientDisconnectStarted: { event: 'client_disconnect_started', message: 'Started disconnecting a client' },
  clientDisconnectFailed: { event: 'client_disconnect_failed', message: 'Could not disconnect the client' },
  clientDisconnectFinished: { event: 'client_disconnect_finished', message: 'Disconnected a client' },
  userLinked: { event: 'user_linked', message: 'Linked a listed user' },
  clientRecognized: { event: 'client_recognized', message: 'A known client app registered again' },
  mcpChanged: { event: 'mcp_changed', message: 'Changed an MCP' },
  mcpDeleted: { event: 'mcp_deleted', message: 'Deleted an MCP' },
  toolsNeedReview: { event: 'tools_need_review', message: 'An MCP has new or changed tools' },
  mcpNotSaved: { event: 'mcp_not_saved', message: 'Could not save the tools of an MCP' },
  accessGroupCreated: { event: 'access_group_created', message: accessGroupChangeMessage },
  accessGroupChanged: { event: 'access_group_changed', message: accessGroupChangeMessage },
  accessGroupRemoved: { event: 'access_group_removed', message: accessGroupChangeMessage },
  apiKeyCreated: { event: 'api_key_created', message: credentialChangeMessage },
  credentialChanged: { event: 'credential_changed', message: credentialChangeMessage },
  credentialDeleted: { event: 'credential_deleted', message: credentialChangeMessage },
  userCreated: { event: 'user_created', message: listedUserChangeMessage },
  userChanged: { event: 'user_changed', message: listedUserChangeMessage },
} as const satisfies Record<string, LogEvent>;

export const API_KEY_PREFIX = 'mcpk_';

export const AUTO_APPROVAL_SETTING = 'auto_approval';

/** Caps pending client registrations so unknown clients cannot fill the database. */
export const MAX_PENDING_CLIENTS = 100;

export const MAX_GRANTED_TOOLS_PER_MCP = 1000;
export const MAX_MCPS_PER_ACCESS_CHANGE = 100;
export const MAX_GROUPS_PER_ACCESS_CHANGE = 100;
export const API_KEY_RANDOM_BYTES = 32;
export const MAX_AUTO_APPROVAL_MCPS = 100;
export const MAX_CREDENTIAL_NAME_CHARS = 100;
export const TOOL_GRANT_INSERT_BATCH_ROWS = 400;
export const CREDENTIAL_LAST_USED_INTERVAL_MS = 5 * 60_000;
export const MAX_MCP_HOSTNAME_CHARS = 253;
export const MAX_DIRECT_USER_MCPS = 100;

export const CREDENTIAL_ID_PREFIX = 'crd_';
export const MCP_ID_PREFIX = 'mcp_';
export const ACCESS_GROUPS_PATH = '/api/v1/access-groups';
export const AUTO_APPROVAL_PATH = '/api/v1/auto-approval';
export const API_KEYS_PATH = '/api/v1/api-keys';
export const CLIENTS_PATH = '/api/v1/clients';
export const USERS_PATH = '/api/v1/users';
export const USER_INVITATIONS_SEGMENT = 'invitations';
export const MCPS_PATH = '/api/v1/mcps';
export const ME_PATH = '/api/v1/me';
export const TOOLS_PATH = '/api/v1/tools';
