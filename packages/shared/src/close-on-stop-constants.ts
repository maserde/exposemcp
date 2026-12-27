import type { LogEvent } from '@exposemcp/shared/logging/log-event.ts';

export const closeOnStopLogEvents = {
  stopping: { event: 'stopping', message: 'Stopping' },
  stopFailed: { event: 'stop_failed', message: 'Could not stop cleanly' },
  uncaughtError: { event: 'uncaught_error', message: 'An unexpected error stopped the process' },
} as const satisfies Record<string, LogEvent>;
