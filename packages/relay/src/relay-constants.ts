import type { LogEvent } from '@exposemcp/shared';

export const relayLogEvents = {
  started: { event: 'relay_started', message: 'The Relay started' },
} as const satisfies Record<string, LogEvent>;

export const relayConstants = {
  connectionPath: '/api/v1/relay-connection',
} as const;
