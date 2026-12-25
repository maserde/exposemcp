import { mkdir } from 'node:fs/promises';
import { closeOnStop, createLogger, RUNNER_PORT, startLogCleanup } from '@mcp-platform/shared';
import { pairWithHub, readPairing } from './pairing/pairing.ts';
import { DATA_DIR, LAUNCHER_SOCKET, MCP_CONFIG_FILE, relayPaths } from './paths.ts';
import { Relay } from './relay.ts';

const { LOG_LEVEL, HUB_URL, PAIRING_TOKEN } = process.env;
const runnerPort = Number(process.env.RUNNER_PORT ?? RUNNER_PORT);
if (!Number.isInteger(runnerPort) || runnerPort < 1 || runnerPort > 65_535) {
  throw new Error('RUNNER_PORT must be a port number between 1 and 65535.');
}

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
  runnerFile: paths.runner,
  runnerPort,
  configFile: MCP_CONFIG_FILE,
  approvalsFile: paths.approvals,
  launcherSocket: LAUNCHER_SOCKET,
  env: process.env,
  logger,
});
// The logs of a Relay stay on its own machine (BE-45).
const stopCleanup = startLogCleanup({
  dir: paths.logs,
  retention: async () => ({ app: 7, audit: 7, 'audit-inputs': 7 }),
  logger,
});
closeOnStop(logger, async () => {
  stopCleanup();
  await relay.close();
});
await relay.start();
logger.info({ event: 'relay_started' }, 'The Relay started');
