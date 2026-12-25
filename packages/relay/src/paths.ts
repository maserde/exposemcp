import { join } from 'node:path';

/** Where the Relay keeps its data. The service and the CLI use the same paths. */
export function relayPaths(dataDir: string) {
  return {
    pairing: join(dataDir, 'relay.json'),
    runner: join(dataDir, 'runner.json'),
    approvals: join(dataDir, 'approvals.json'),
    logs: join(dataDir, 'logs'),
  };
}

export const DATA_DIR = process.env.DATA_DIR ?? '/data';
/** In a volume that only the Relay and the Launcher share (BE-32). */
export const LAUNCHER_SOCKET = process.env.LAUNCHER_SOCKET ?? '/launcher/launcher.sock';
export const MCP_CONFIG_FILE = process.env.MCP_CONFIG_FILE ?? '/config/mcp.json';
