import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { closeOnStop, createLogger, fileSystemModes } from '@exposemcp/shared';
import { createHub } from './hub.ts';
import { DEFAULT_ACTIVITY_DAYS, DEFAULT_RETENTION, hubLogEvents } from './hub-constants.ts';
import { CONSOLE_PAGE, DATA_DIR, hubPaths, TUNNEL_DIR } from './paths.ts';

const { PORT = '8080', LOG_LEVEL, AUDIT_DAYS, AUDIT_INPUTS_DAYS, ACTIVITY_DAYS } = process.env;

// Only the owner may read the data: it contains keys and logs.
process.umask(fileSystemModes.ownerOnlyUmask);
const paths = hubPaths(DATA_DIR, TUNNEL_DIR);
await mkdir(paths.logs, { recursive: true });
const logger = createLogger({ service: 'hub', dir: paths.logs, level: LOG_LEVEL });

// The image always has the console. A Hub that runs from the source can start without it.
const hasConsole = existsSync(CONSOLE_PAGE);
if (!hasConsole) {
  logger.warn({ event: hubLogEvents.consoleNotBuilt.event }, hubLogEvents.consoleNotBuilt.message);
}

try {
  const hub = await createHub({
    paths,
    logger,
    consolePage: hasConsole ? CONSOLE_PAGE : undefined,
    activityDays: Number(ACTIVITY_DAYS ?? DEFAULT_ACTIVITY_DAYS),
    retention: {
      auditDays: Number(AUDIT_DAYS ?? DEFAULT_RETENTION.auditDays),
      auditInputsDays: Number(AUDIT_INPUTS_DAYS ?? DEFAULT_RETENTION.auditInputsDays),
    },
  });
  // A crash can leave the old socket file behind.
  await rm(paths.ownerSocket, { force: true });
  await hub.ownerServer.listen({ path: paths.ownerSocket });
  await hub.publicServer.listen({ host: '0.0.0.0', port: Number(PORT) });
  closeOnStop(logger, hub.close);
  logger.info({ event: hubLogEvents.hubStarted.event, port: Number(PORT) }, hubLogEvents.hubStarted.message);
} catch (error) {
  logger.fatal({ event: hubLogEvents.hubStartFailed.event, error }, hubLogEvents.hubStartFailed.message);
  // Exit now, because a part that did start would keep a broken Hub running.
  process.exit(1);
}
