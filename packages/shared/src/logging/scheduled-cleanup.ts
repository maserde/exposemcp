import type { Logger } from 'pino';
import { deleteOldLogs, type LogRetention } from './cleanup.ts';
import { loggingLimits, loggingLogEvents } from './logging-constants.ts';

export interface LogCleanupOptions {
  dir: string;
  /** Read for every run, because it can change while the service runs. */
  retention: () => Promise<LogRetention>;
  logger: Logger;
}

/** Deletes old daily files now and then every hour. Returns a function that stops it. */
export function startLogCleanup({ dir, retention, logger }: LogCleanupOptions): () => void {
  /** Prunes old daily log files using current retention settings and logs removals or failures. */
  const run = async (): Promise<void> => {
    try {
      const files = await deleteOldLogs(dir, await retention(), new Date());
      if (files.length > 0) {
        logger.info({ event: loggingLogEvents.oldLogsDeleted.event, files }, loggingLogEvents.oldLogsDeleted.message);
      }
    } catch (error) {
      logger.error({ event: loggingLogEvents.cleanupFailed.event, error }, loggingLogEvents.cleanupFailed.message);
    }
  };
  void run();
  const timer = setInterval(() => void run(), loggingLimits.cleanupIntervalMs);
  return () => clearInterval(timer);
}
