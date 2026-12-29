export const ROLES_PATH = '/api/v1/roles';
export const RESERVED_ROLE_NAMES: ReadonlySet<string> = new Set(['owner', 'user']);

export const roleLogEvents = {
  created: { event: 'role_created', message: 'Created a role' },
  changed: { event: 'role_changed', message: 'Changed a role' },
  removed: { event: 'role_removed', message: 'Removed a role' },
  assigned: { event: 'role_assigned', message: 'Changed a user role assignment' },
} as const;
