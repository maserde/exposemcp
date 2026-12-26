import { homedir } from 'node:os';
import { join } from 'node:path';

export interface RelayPaths {
  config: string;
  backups: string;
  restoreMarker: string;
  restoreInProgress: string;
  restoreFinished: string;
  env: string;
  pairing: string;
  logs: string;
  serviceErrors: string;
  program: string;
}

/** Where the Relay keeps its files. The service and the CLI use the same paths. */
export function relayPaths(dataDir: string): RelayPaths {
  return {
    config: join(dataDir, 'mcp.json'),
    backups: join(dataDir, 'backups'),
    /** The running Relay reloads after every restored file is in place. */
    restoreMarker: join(dataDir, 'backups', '.restored'),
    restoreInProgress: join(dataDir, 'backups', '.restore-in-progress'),
    /** The last completed attempt, successful or rolled back. */
    restoreFinished: join(dataDir, 'backups', '.restore-finished'),
    /** Secrets for references such as ${GRAFANA_TOKEN} in mcp.json. */
    env: join(dataDir, '.env'),
    pairing: join(dataDir, 'relay.json'),
    logs: join(dataDir, 'logs'),
    /** Errors from before the log files are open (macOS). */
    serviceErrors: join(dataDir, 'service-errors.log'),
    /** The copy of the Relay that the service runs (BE-58). */
    program: join(dataDir, 'relay.mjs'),
  };
}

export const DATA_DIR = process.env.DATA_DIR ?? join(homedir(), '.exposemcp');
