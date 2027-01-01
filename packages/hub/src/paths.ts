import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HUB_DATABASE_FILENAME, HUB_ENCRYPTION_KEY_FILENAME, HUB_IDENTITY_FILENAME } from '@exposemcp/shared';

/** Where the Hub keeps its data. The server and the CLI use the same paths. */
export interface HubPaths {
  database: string;
  activity: string;
  backups: string;
  identity: string;
  encryptionKey: string;
  logs: string;
  lokiCheckpoint: string;
  tunnelToken: string;
  ownerSocket: string;
}

/** Builds Hub storage paths, placing the tunnel token in a separate directory when supplied. */
export function hubPaths(dataDir: string, tunnelDir: string = dataDir): HubPaths {
  return {
    database: join(dataDir, HUB_DATABASE_FILENAME),
    activity: join(dataDir, 'activity.sqlite'),
    backups: join(dataDir, 'backups'),
    identity: join(dataDir, HUB_IDENTITY_FILENAME),
    encryptionKey: join(dataDir, HUB_ENCRYPTION_KEY_FILENAME),
    logs: join(dataDir, 'logs'),
    lokiCheckpoint: join(dataDir, 'loki-checkpoint.json'),
    /** In its own volume, because the container of the tunnel reads it (INF-01). */
    tunnelToken: join(tunnelDir, 'token'),
    ownerSocket: join(dataDir, 'hub.sock'),
  };
}

/** The console built for the Hub, in the source and in the image (FE-03). */
export const CONSOLE_PAGE = fileURLToPath(new URL('../../console/dist/hub/index.html', import.meta.url));

export const DATA_DIR = process.env.DATA_DIR ?? '/data';
export const TUNNEL_DIR = process.env.TUNNEL_DIR ?? '/tunnel';
