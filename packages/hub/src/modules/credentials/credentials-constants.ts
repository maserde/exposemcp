import type { LogEvent } from '@exposemcp/shared';

const credentialChangeMessage = 'Changed a credential';

export const credentialLogEvents = {
  apiKeyCreated: { event: 'api_key_created', message: credentialChangeMessage },
  credentialChanged: { event: 'credential_changed', message: credentialChangeMessage },
  credentialDeleted: { event: 'credential_deleted', message: credentialChangeMessage },
} as const satisfies Record<string, LogEvent>;

export const API_KEY_PREFIX = 'mcpk_';
export const API_KEY_RANDOM_BYTES = 32;
export const MAX_CREDENTIAL_NAME_CHARS = 100;
export const CREDENTIAL_ID_PREFIX = 'crd_';
export const API_KEYS_PATH = '/api/v1/api-keys';
export const CLIENTS_PATH = '/api/v1/clients';
