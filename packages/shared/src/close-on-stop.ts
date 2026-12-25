import type { Logger } from 'pino';

/** Closes everything cleanly when Docker or the owner stops the process, and logs an unexpected end. */
export function closeOnStop(logger: Logger, close: () => Promise<void>): void {
  const stop = (reason: string, exitCode: number) => {
    logger.info({ event: 'stopping', reason }, 'Stopping');
    close().then(
      () => process.exit(exitCode),
      (error: unknown) => {
        logger.error({ event: 'stop_failed', error }, 'Could not stop cleanly');
        process.exit(1);
      },
    );
  };
  process.once('SIGTERM', () => stop('SIGTERM', 0));
  process.once('SIGINT', () => stop('SIGINT', 0));
  process.on('uncaughtException', (error) => {
    logger.fatal({ event: 'uncaught_error', error }, 'An unexpected error stopped the process');
    process.exit(1);
  });
}
