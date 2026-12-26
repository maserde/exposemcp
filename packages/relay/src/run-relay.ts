import { mkdir } from 'node:fs/promises';
import type { LogType } from '@exposemcp/shared';
import { closeOnStop, createLogger, startLogCleanup } from '@exposemcp/shared';
import { DATA_DIR, relayPaths } from './paths.ts';
import { Relay } from './relay.ts';
import { relayLogEvents } from './relay-constants.ts';

/** Runs the Relay until the process is stopped. */
export async function runRelay(): Promise<void> {
  const paths = relayPaths(DATA_DIR);
  // Only the owner may read the data. A umask would also change the files that the MCPs create.
  await mkdir(paths.logs, { recursive: true, mode: 0o700 });
  const logger = createLogger({ service: 'relay', dir: paths.logs, level: process.env.LOG_LEVEL });
  const relay = new Relay({ paths, env: process.env, logger });
  // The logs of a Relay stay on its own machine (BE-45).
  const stopCleanup = startLogCleanup({
    dir: paths.logs,
    retention: async (): Promise<Record<LogType, number>> => ({ app: 7, audit: 7, 'audit-inputs': 7 }),
    logger,
  });
  closeOnStop(logger, async () => {
    stopCleanup();
    await relay.close();
  });
  await relay.start();
  logger.info({ event: relayLogEvents.started.event }, relayLogEvents.started.message);
}
