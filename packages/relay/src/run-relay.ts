import { mkdir } from 'node:fs/promises';
import type { LogType } from '@exposemcp/shared';
import { closeOnStop, createLogger, fileSystemModes, startLogCleanup } from '@exposemcp/shared';
import { DATA_DIR, relayPaths } from './paths.ts';
import { Relay } from './relay.ts';
import { relayConstants, relayLogEvents } from './relay-constants.ts';

/** Runs the Relay until the process is stopped. */
export async function runRelay(): Promise<void> {
  const paths = relayPaths(DATA_DIR);
  // Only the owner may read the data. A umask would also change the files that the MCPs create.
  await mkdir(paths.logs, { recursive: true, mode: fileSystemModes.ownerOnlyDirectoryMode });
  const logger = createLogger({ service: 'relay', dir: paths.logs, level: process.env.LOG_LEVEL });
  const relay = new Relay({ paths, env: process.env, logger });
  // The logs of a Relay stay on its own machine (BE-45).
  const stopCleanup = startLogCleanup({
    dir: paths.logs,
    retention: async (): Promise<Record<LogType, number>> => ({
      app: relayConstants.logRetentionDays,
      audit: relayConstants.logRetentionDays,
      'audit-inputs': relayConstants.logRetentionDays,
    }),
    logger,
  });
  closeOnStop(logger, async () => {
    stopCleanup();
    await relay.close();
  });
  await relay.start();
  logger.info({ event: relayLogEvents.started.event }, relayLogEvents.started.message);
}
