import type { LogEvent } from '@exposemcp/shared';

export const dbLogEvents = {
  dailyBackupStarted: { event: 'daily_backup_started', message: 'Creating the daily database backup' },
  dailyBackupCreated: { event: 'daily_backup_created', message: 'Created the daily database backup' },
  dailyBackupFailed: { event: 'daily_backup_failed', message: 'Could not complete the daily database backup' },
  beforeUpdateBackupStarted: {
    event: 'before_update_backup_started',
    message: 'Creating a database backup before migrations',
  },
  beforeUpdateBackupFailed: {
    event: 'before_update_backup_failed',
    message: 'Could not back up the database before migrations',
  },
  beforeUpdateBackupCreated: {
    event: 'before_update_backup_created',
    message: 'Created a database backup before migrations',
  },
  beforeUpdateBackupCleanupFailed: {
    event: 'before_update_backup_cleanup_failed',
    message: 'Could not remove old pre-migration backups',
  },
} as const satisfies Record<string, LogEvent>;

export const BACKUP_RETENTION_FILES = 7;

export const BACKUP_INTERVAL_MS = 60 * 60_000;

export const databaseErrorCodes = {
  postgresUniqueViolation: '23505',
  sqliteUniqueViolation: 'SQLITE_CONSTRAINT_UNIQUE',
  sqliteNotDatabase: 'SQLITE_NOTADB',
  sqliteCorrupt: 'SQLITE_CORRUPT',
} as const;
