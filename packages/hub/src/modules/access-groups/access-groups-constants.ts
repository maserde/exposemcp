import type { LogEvent } from '@exposemcp/shared';

const accessGroupChangeMessage = 'Changed an access group';

export const accessGroupLogEvents = {
  accessGroupCreated: { event: 'access_group_created', message: accessGroupChangeMessage },
  accessGroupChanged: { event: 'access_group_changed', message: accessGroupChangeMessage },
  accessGroupRemoved: { event: 'access_group_removed', message: accessGroupChangeMessage },
} as const satisfies Record<string, LogEvent>;

export const ACCESS_GROUPS_PATH = '/api/v1/access-groups';
