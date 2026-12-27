import { MIB_BYTES } from '@exposemcp/shared/size-constants.ts';
import type { LogEvent } from './log-event.ts';

export const loggingLogEvents = {
  oldLogsDeleted: { event: 'old_logs_deleted', message: 'Deleted old log files' },
  cleanupFailed: { event: 'log_cleanup_failed', message: 'Could not delete old log files' },
  lineOversized: { event: 'log_line_oversized', message: 'Skipped oversized daily log line' },
  linesSkipped: { event: 'log_lines_skipped', message: 'Skipped damaged daily log lines' },
  followerRecovered: { event: 'log_follower_recovered', message: 'Log follower recovered' },
  followerFailed: { event: 'log_follower_failed', message: 'Log follower operation failed; will retry' },
} as const satisfies Record<string, LogEvent>;

export const loggingLimits = {
  batchLines: 250,
  batchBytes: MIB_BYTES,
  pollIntervalMs: 1000,
  backoffFactor: 2,
  readChunkBytes: 16 * 1024,
  maxPollIntervalMs: 60_000,
  maxBackoffMs: 60_000,
  cleanupIntervalMs: 60 * 60_000,
} as const;

export const loggingDiagnosticMessages = {
  /** Reports an app-log write failure directly to stderr. */
  appLogWriteFailed: (code: unknown): string => `Could not write app log file (${code}).\n`,
} as const;

export const LOG_FOLLOWER_ABORT_ERROR_NAME = 'AbortError';

export const LINE_FEED_BYTE = 10;

export const DAILY_LOG_FILENAME_PATTERN = /^(app|audit-inputs|audit)-(\d{4}-\d{2}-\d{2})\.log$/;
