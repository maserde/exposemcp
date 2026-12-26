import type { LogEvent } from '@exposemcp/shared';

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

export const MAX_PENDING_CLIENTS = 100;
