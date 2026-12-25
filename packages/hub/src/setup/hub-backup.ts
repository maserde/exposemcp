import { access, constants, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { extname, join } from 'node:path';
import {
  backupTimestamp,
  checkRestoreTargets,
  createLogger,
  makeBackupDirectory,
  readBackup,
  readBackupPassword,
  restoreFiles,
  writeBackup,
} from '@exposemcp/shared';
import { snapshotDatabase, validateDatabase } from '../db/backup-database.ts';
import { HubIdentityStore } from '../identity/hub-identity-store.ts';
import type { HubPaths } from '../paths.ts';
import { Encryption } from '../settings/encryption.ts';
import { recordChange } from './set-up-hub.ts';

/** Checks whether a local process accepts connections on the Hub owner socket. */
function requireStopped(socketPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    socket.once('connect', () => {
      socket.destroy();
      reject(
        new Error(
          'The Hub is running. Run "docker compose stop hub", then "docker compose run --rm hub hub backup restore <file>".',
        ),
      );
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') {
        resolve();
        return;
      }
      reject(
        new Error('Could not verify that the Hub is stopped. Check the owner socket and try again.', { cause: error }),
      );
    });
    socket.setTimeout(2_000, () => {
      socket.destroy();
      reject(new Error('Timed out checking the owner socket. Stop the Hub before restoring.'));
    });
  });
}

/** Saves a consistent database snapshot and exactly the two Hub key files in age. */
export async function exportHub(paths: HubPaths, password: string): Promise<string> {
  await makeBackupDirectory(paths.backups);
  const dir = await mkdtemp(join(paths.backups, '.hub-export-'));
  try {
    const database = join(dir, 'hub.sqlite');
    await snapshotDatabase(paths.database, database);
    const file = join(paths.backups, `export-${backupTimestamp()}.age`);
    await writeBackup(
      file,
      'hub',
      {
        'hub.sqlite': (await readFile(database)).toString('base64'),
        'encryption-key.json': (await readFile(paths.encryptionKey)).toString('base64'),
        'hub-identity.json': (await readFile(paths.identity)).toString('base64'),
      },
      password,
    );
    await auditBackup(paths, 'hub_backup_exported', { format: 'age' });
    return file;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Shows how to import a backup as the container user, even on a fresh volume. */
export function composeRestoreCommands(format: '.age' | '.sqlite'): string {
  const file = `/data/backups/restore${format}`;
  return [
    `docker compose run --rm -T hub sh -c 'umask 077; mkdir -p /data/backups && cat > ${file}' < <file>`,
    `docker compose run --rm hub hub backup restore ${file}`,
  ].join('\n');
}

/** Gives an actionable error when the container cannot read a host-owned backup. */
async function readRestoreSource<T>(format: '.age' | '.sqlite', read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EACCES') {
      throw new Error(
        `The Hub cannot read the backup (EACCES). From the host, import it as the container user:\n${composeRestoreCommands(format)}`,
      );
    }
    throw error;
  }
}

/** Verifies both key files through the same loaders used at Hub startup. */
async function validateKeys(encryptionKey: string, identity: string): Promise<void> {
  const encryption = await Encryption.load(encryptionKey).catch(() => null);
  // Loading checks the JWK shape; using it checks the actual key size.
  const validated = await encryption?.encrypt('backup key validation').catch(() => null);
  if (!validated) {
    throw new Error('A valid encryption-key.json is required. Restore a Hub export if the original key is missing.');
  }
  if (!(await HubIdentityStore.load(identity).catch(() => null))) {
    throw new Error('A valid hub-identity.json is required. Restore a Hub export if the original identity is missing.');
  }
}

/** Validates staged files in the writable data volume before any live file is moved. */
export async function restoreHub(
  paths: HubPaths,
  source: string,
  replace: boolean,
  getPassword: () => Promise<string> = readBackupPassword,
): Promise<string | null> {
  await requireStopped(paths.ownerSocket);
  const format = extname(source);
  if (format !== '.age' && format !== '.sqlite') {
    throw new Error('Use a Hub export (.age) or an automatic database backup (.sqlite).');
  }
  await readRestoreSource(format, () => access(source, constants.R_OK));
  const password = format === '.age' ? await getPassword() : null;
  const files = password === null ? null : await readRestoreSource(format, () => readBackup(source, 'hub', password));
  const destinations = [
    `${paths.database}-wal`,
    `${paths.database}-shm`,
    `${paths.database}-journal`,
    paths.database,
    ...(files ? [paths.encryptionKey, paths.identity] : []),
  ];
  await checkRestoreTargets(destinations, replace);
  await makeBackupDirectory(paths.backups);
  const stage = await mkdtemp(join(paths.backups, '.restore-'));
  try {
    const database = join(stage, 'hub.sqlite');
    const staged = new Map([[paths.database, database]]);
    if (files) {
      const encryptionKey = join(stage, 'encryption-key.json');
      const identity = join(stage, 'hub-identity.json');
      for (const [name, content] of Object.entries(files)) {
        await writeFile(join(stage, name), Buffer.from(content, 'base64'), { flag: 'wx', mode: 0o600 });
      }
      await validateKeys(encryptionKey, identity);
      staged.set(paths.encryptionKey, encryptionKey);
      staged.set(paths.identity, identity);
    } else {
      await validateKeys(paths.encryptionKey, paths.identity);
      try {
        await readRestoreSource(format, () => snapshotDatabase(source, database));
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          (error.code === 'SQLITE_CORRUPT' || error.code === 'SQLITE_NOTADB')
        ) {
          throw new Error('The backup database is damaged or is not a SQLite database.');
        }
        throw error;
      }
    }
    validateDatabase(database);
    await requireStopped(paths.ownerSocket);
    const saved = await restoreFiles(paths.backups, destinations, staged, replace);
    await auditBackup(paths, 'hub_backup_restored', { format: format.slice(1), replaced: saved !== null });
    return saved;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** Audit logging follows offline setup and must not undo a completed backup operation. */
async function auditBackup(paths: HubPaths, event: string, details: Record<string, unknown>): Promise<void> {
  try {
    await mkdir(paths.logs, { recursive: true, mode: 0o700 });
    recordChange(paths, event, details, createLogger({ service: 'hub', dir: paths.logs, toStdout: false }));
  } catch {
    process.stderr.write('Could not create the Hub audit log directory.\n');
  }
}
