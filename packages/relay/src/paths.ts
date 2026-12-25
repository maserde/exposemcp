import { join } from 'node:path';

/** Where the Relay keeps its data. The service and the CLI use the same paths. */
export function relayPaths(dataDir: string) {
  return {
    pairing: join(dataDir, 'relay.json'),
    logs: join(dataDir, 'logs'),
    logCheckpoint: join(dataDir, 'log-checkpoint.json'),
  };
}

export const DATA_DIR = process.env.DATA_DIR ?? '/data';
export const MCP_CONFIG_FILE = process.env.MCP_CONFIG_FILE ?? '/config/mcp.json';
