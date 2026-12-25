import { join } from 'node:path';

/** Where the Hub keeps its data. The server and the CLI use the same paths. */
export function hubPaths(dataDir: string) {
  return {
    database: join(dataDir, 'hub.sqlite'),
    identity: join(dataDir, 'hub-identity.json'),
    encryptionKey: join(dataDir, 'encryption-key.json'),
    logs: join(dataDir, 'logs'),
    lokiCheckpoint: join(dataDir, 'loki-checkpoint.json'),
    ownerSocket: join(dataDir, 'hub.sock'),
  };
}
export type HubPaths = ReturnType<typeof hubPaths>;

export const DATA_DIR = process.env.DATA_DIR ?? '/data';
