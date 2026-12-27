import type { LogEvent } from '@exposemcp/shared';

export const ownClientLogEvents = {
  clientDisconnectStarted: { event: 'client_disconnect_started', message: 'Started disconnecting a client' },
  clientDisconnectFailed: { event: 'client_disconnect_failed', message: 'Could not disconnect the client' },
  clientDisconnectFinished: { event: 'client_disconnect_finished', message: 'Disconnected a client' },
} as const satisfies Record<string, LogEvent>;

export const ME_PATH = '/api/v1/me';
