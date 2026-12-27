import type { LogEvent } from '@exposemcp/shared';

const listedUserChangeMessage = 'Changed a listed user and their access';

export const userLogEvents = {
  userRemoved: { event: 'user_removed', message: 'Removed a user and blocked all their clients' },
  userCreated: { event: 'user_created', message: listedUserChangeMessage },
  userChanged: { event: 'user_changed', message: listedUserChangeMessage },
} as const satisfies Record<string, LogEvent>;

export const MAX_DIRECT_USER_MCPS = 100;
export const USERS_PATH = '/api/v1/users';
export const USER_INVITATIONS_SEGMENT = 'invitations';
