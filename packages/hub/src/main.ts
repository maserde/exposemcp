import { mkdir, rm } from 'node:fs/promises';
import { closeOnStop, createLogger } from '@mcp-platform/shared';
import { createHub } from './hub.ts';
import { DATA_DIR, hubPaths } from './paths.ts';

const { PORT = '8080', LOG_LEVEL, HUB_TEST_KEY, HUB_TEST_RELAY, HUB_TEST_MCP } = process.env;

// Only the owner may read the data: it contains keys and logs.
process.umask(0o077);
const paths = hubPaths(DATA_DIR);
await mkdir(paths.logs, { recursive: true });
const logger = createLogger({ service: 'hub', dir: paths.logs, level: LOG_LEVEL });

try {
  const hub = await createHub({ paths, logger, test: { key: HUB_TEST_KEY, relay: HUB_TEST_RELAY, mcp: HUB_TEST_MCP } });
  // A crash can leave the old socket file behind.
  await rm(paths.ownerSocket, { force: true });
  await hub.ownerServer.listen({ path: paths.ownerSocket });
  await hub.publicServer.listen({ host: '0.0.0.0', port: Number(PORT) });
  closeOnStop(logger, hub.close);
  logger.info({ event: 'hub_started', port: Number(PORT) }, 'The Hub started');
} catch (error) {
  logger.fatal({ event: 'hub_start_failed', error }, 'The Hub could not start');
  // Exit now, because a part that did start would keep a broken Hub running.
  process.exit(1);
}
