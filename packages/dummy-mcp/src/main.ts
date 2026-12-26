import { MAX_TCP_PORT } from './dummy-mcp-constants.ts';
import { startDummyMcp } from './start-dummy-mcp.ts';

const port = Number(process.env.PORT ?? '9100');
if (!Number.isInteger(port) || port < 0 || port > MAX_TCP_PORT) {
  throw new Error('PORT must be an integer from 0 to 65535.');
}

const mcp = await startDummyMcp({ port, host: '0.0.0.0' });
/** Closes the dummy MCP on a stop signal and reports shutdown failures. */
const shutdown = (): void => {
  void mcp.close().catch((cause: unknown) => {
    throw new Error('Dummy MCP failed to shut down.', { cause });
  });
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
