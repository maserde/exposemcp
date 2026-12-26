import type { LogEvent } from '@exposemcp/shared';

export const externalResourcesLogEvents = {
  externalResourceFailed: { event: 'external_resource_failed', message: 'A public address failed' },
  externalResourceDeleted: { event: 'external_resource_deleted', message: 'Deleted a resource' },
  externalResourceCreated: { event: 'external_resource_created', message: 'Created a resource' },
} as const satisfies Record<string, LogEvent>;

export const TUNNEL_SETTING = 'tunnel_name';

export const PUBLIC_ADDRESSES_PATH = '/api/v1/public-addresses';
