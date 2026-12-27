import type { LogEvent } from '@exposemcp/shared';

export const serverLogEvents = {
  relayConnectionFailed: { event: 'relay_connection_failed', message: 'Could not accept a connection' },
} as const satisfies Record<string, LogEvent>;

export const ownerAuditEvents = { ownerChange: 'owner_change' } as const;
