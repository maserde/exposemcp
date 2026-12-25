import { mkdir } from 'node:fs/promises';
import { closeOnStop, createLogger, startLogCleanup } from '@mcp-platform/shared';
import Docker from 'dockerode';
import { startLauncherServer } from './launcher-server.ts';
import { McpRunner } from './mcp-runner.ts';

const {
  LOG_LEVEL,
  LOG_DIR = '/data/logs',
  SOCKET_PATH = '/launcher/launcher.sock',
  INSTANCE = 'mcp-platform',
  GUARD_IMAGE = 'mcp-platform/mcp-guard:0.1.0',
  RUNNER_IMAGE = 'mcp-platform/mcp-runner:0.1.0',
} = process.env;

await mkdir(LOG_DIR, { recursive: true, mode: 0o700 });
const logger = createLogger({ service: 'launcher', dir: LOG_DIR, level: LOG_LEVEL });
try {
  const runner = new McpRunner({
    docker: new Docker({ socketPath: '/var/run/docker.sock' }),
    instance: INSTANCE,
    guardImage: GUARD_IMAGE,
    runnerImage: RUNNER_IMAGE,
    logger,
  });
  await runner.prepare();
  const server = await startLauncherServer({ socketPath: SOCKET_PATH, runner, logger });
  const stopCleanup = startLogCleanup({
    dir: LOG_DIR,
    retention: async () => ({ app: 7, audit: 7, 'audit-inputs': 7 }),
    logger,
  });
  closeOnStop(logger, async () => {
    stopCleanup();
    await server.close();
    await runner.close();
  });
  logger.info({ event: 'launcher_started' }, 'The Launcher started');
} catch (error) {
  logger.fatal({ event: 'launcher_start_failed', error }, 'The Launcher could not start');
  process.exit(1);
}
