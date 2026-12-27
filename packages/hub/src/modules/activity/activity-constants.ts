import type { LogEvent } from '@exposemcp/shared';

export const activityLogEvents = {
  activityCleanupFailed: { event: 'activity_cleanup_failed', message: 'Could not clean up activity' },
  activityDatabaseDamaged: {
    event: 'activity_database_damaged',
    message: 'Moving the damaged activity database aside',
  },
  activityUnavailable: { event: 'activity_unavailable', message: 'Could not open the activity database' },
} as const satisfies Record<string, LogEvent>;

export const ACTIVITY_CLEANUP_INTERVAL_MS = 60 * 60_000;

export const ACTIVITY_CLEANUP_BATCH_ROWS = 1000;

export const ACTIVITY_DATABASE_FILE_SUFFIXES = ['', '-wal', '-shm'];

export const ACTIVITY_MAX_RETAINED_ROWS = 500_000;
