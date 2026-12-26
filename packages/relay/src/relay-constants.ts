import type { LogEvent } from '@exposemcp/shared';

export const relayLogEvents = {
  started: { event: 'relay_started', message: 'The Relay started' },
  restoreTimedOut: {
    event: 'relay_restore_timed_out',
    message:
      'Relay restore did not finish. Check the active files and backups before removing the restore marker or retrying.',
  },
  restoreCheckFailed: { event: 'relay_restore_check_failed', message: 'Could not check the Relay restore marker' },
} as const satisfies Record<string, LogEvent>;

export const relayConstants = {
  filePollIntervalMs: 2_000,
  logRetentionDays: 7,
  restorePollIntervalMs: 25,
  restoreWaitMs: 2_000,
} as const;
