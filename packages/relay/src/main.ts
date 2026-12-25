import { mkdir } from 'node:fs/promises';
import { closeOnStop, createLogger, startLogCleanup } from '@mcp-platform/shared';
import { pairWithHub, readPairing } from './pairing/pairing.ts';
import { DATA_DIR, MCP_CONFIG_FILE, relayPaths } from './paths.ts';
import { Relay } from './relay.ts';

const { LOG_LEVEL, HUB_URL, PAIRING_TOKEN } = process.env;

// Only the owner may read the data: it contains keys and logs.
process.umask(0o077);
const paths = relayPaths(DATA_DIR);
await mkdir(paths.logs, { recursive: true });
const logger = createLogger({ service: 'relay', dir: paths.logs, level: LOG_LEVEL });

if (HUB_URL && PAIRING_TOKEN && !(await readPairing(paths.pairing))) {
  try {
    const { relayId } = await pairWithHub(paths.pairing, HUB_URL, PAIRING_TOKEN);
    logger.info({ event: 'relay_paired', relayId }, 'Paired with the Hub');
  } catch (error) {
    logger.error({ event: 'relay_pair_failed', error }, 'Could not pair with the Hub');
  }
}

const relay = new Relay({
  pairingFile: paths.pairing,
  configFile: MCP_CONFIG_FILE,
  logsDir: paths.logs,
  logCheckpointFile: paths.logCheckpoint,
  env: process.env,
  logger,
});
// A Relay writes only app logs. The Hub has a copy of them (BE-23).
const stopCleanup = startLogCleanup({
  dir: paths.logs,
  retention: async () => ({ app: 7, relay: 7, audit: 7, 'audit-inputs': 7 }),
  logger,
});
closeOnStop(logger, async () => {
  stopCleanup();
  await relay.close();
});
await relay.start();
logger.info({ event: 'relay_started' }, 'The Relay started');
