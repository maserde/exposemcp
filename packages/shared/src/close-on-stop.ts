import type { Logger } from 'pino';
import { closeOnStopLogEvents } from './close-on-stop-constants.ts';

/** Closes everything cleanly when Docker or the owner stops the process, and logs an unexpected end. */
export function closeOnStop(logger: Logger, close: () => Promise<void>): void {
  /** Closes process resources before exiting and uses exit status 1 if cleanup fails. */
  const stop = (reason: string, exitCode: number): void => {
    logger.info({ event: closeOnStopLogEvents.stopping.event, reason }, closeOnStopLogEvents.stopping.message);
    close().then(
      () => process.exit(exitCode),
      (error: unknown) => {
        logger.error({ event: closeOnStopLogEvents.stopFailed.event, error }, closeOnStopLogEvents.stopFailed.message);
        process.exit(1);
      },
    );
  };
  process.once('SIGTERM', () => stop('SIGTERM', 0));
  process.once('SIGINT', () => stop('SIGINT', 0));
  process.on('uncaughtException', (error) => {
    logger.fatal(
      { event: closeOnStopLogEvents.uncaughtError.event, error },
      closeOnStopLogEvents.uncaughtError.message,
    );
    process.exit(1);
  });
}
