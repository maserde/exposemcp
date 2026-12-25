import type { Logger } from 'pino';
import { deleteOldLogs, type LogRetention } from './cleanup.ts';

const INTERVAL_MS = 60 * 60_000;

export interface LogCleanupOptions {
  dir: string;
  /** Read for every run, because it can change while the service runs. */
  retention: () => Promise<LogRetention>;
  logger: Logger;
}

/** Deletes old daily files now and then every hour. Returns a function that stops it. */
export function startLogCleanup({ dir, retention, logger }: LogCleanupOptions): () => void {
  const run = async () => {
    try {
      const files = await deleteOldLogs(dir, await retention(), new Date());
      if (files.length > 0) {
        logger.info({ event: 'old_logs_deleted', files }, 'Deleted old log files');
      }
    } catch (error) {
      logger.error({ event: 'log_cleanup_failed', error }, 'Could not delete old log files');
    }
  };
  void run();
  const timer = setInterval(() => void run(), INTERVAL_MS);
  return () => clearInterval(timer);
}
