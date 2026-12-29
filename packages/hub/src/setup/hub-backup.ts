import { access, constants, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { extname, join } from 'node:path';
import { snapshotDatabase, validateDatabase } from '@exposemcp/hub/db/backup-database.ts';
import type { Database } from '@exposemcp/hub/db/database.ts';
import { databaseErrorCodes } from '@exposemcp/hub/db/db-constants.ts';
import { dbErrors } from '@exposemcp/hub/db/db-errors.ts';
import { HubIdentityStore } from '@exposemcp/hub/identity/hub-identity-store.ts';
import { ConsoleSessionRepository } from '@exposemcp/hub/modules/login/console-session-repository.ts';
import type { HubPaths } from '@exposemcp/hub/paths.ts';
import { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { Integrations, integrationNames } from '@exposemcp/hub/settings/integrations.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import {
  backupTimestamp,
  checkRestoreTargets,
  fileSystemErrorCodes,
  fileSystemModes,
  HUB_DATABASE_FILENAME,
  HUB_ENCRYPTION_KEY_FILENAME,
  HUB_IDENTITY_FILENAME,
  makeBackupDirectory,
  readBackup,
  readBackupPassword,
  restoreFiles,
  writeBackup,
} from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';
import { Kysely, SqliteDialect, sql } from 'kysely';
import { recordOfflineChange } from './set-up-hub.ts';
import { OWNER_SOCKET_CHECK_TIMEOUT_MS, OWNER_SOCKET_CONNECTION_REFUSED, setupAuditEvents } from './setup-constants.ts';
import { setupErrors } from './setup-errors.ts';

/** Checks whether a local process accepts connections on the Hub owner socket. */
export function requireStopped(
  socketPath: string,
  runningError: () => Error = setupErrors.hubStillRunning,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    socket.once('connect', () => {
      socket.destroy();
      reject(runningError());
    });

    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === fileSystemErrorCodes.notFound || error.code === OWNER_SOCKET_CONNECTION_REFUSED) {
        resolve();
        return;
      }

      reject(setupErrors.ownerSocketCheckFailed(error));
    });

    socket.setTimeout(OWNER_SOCKET_CHECK_TIMEOUT_MS, () => {
      socket.destroy();
      reject(setupErrors.ownerSocketCheckTimedOut());
    });
  });
}

/** Saves a consistent database snapshot and exactly the two Hub key files in age. */
export async function exportHub(paths: HubPaths, password: string): Promise<string> {
  await makeBackupDirectory(paths.backups);
  const dir = await mkdtemp(join(paths.backups, '.hub-export-'));
  try {
    const database = join(dir, HUB_DATABASE_FILENAME);
    await snapshotDatabase(paths.database, database);
    const file = join(paths.backups, `export-${backupTimestamp()}.age`);
    await writeBackup(
      file,
      'hub',
      {
        [HUB_DATABASE_FILENAME]: (await readFile(database)).toString('base64'),
        [HUB_ENCRYPTION_KEY_FILENAME]: (await readFile(paths.encryptionKey)).toString('base64'),
        [HUB_IDENTITY_FILENAME]: (await readFile(paths.identity)).toString('base64'),
      },
      password,
    );
    await recordOfflineChange(paths, setupAuditEvents.backupExported, { format: 'age' });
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
    if (error instanceof Error && 'code' in error && error.code === fileSystemErrorCodes.permissionDenied) {
      throw setupErrors.backupUnreadable(composeRestoreCommands(format));
    }
    throw error;
  }
}

/** Validates both key files and returns the encryption instance for staged settings checks. */
async function validateKeys(encryptionKey: string, identity: string): Promise<Encryption> {
  const encryption = await Encryption.load(encryptionKey).catch((): null => null);
  // Loading checks the JWK shape; using it checks the actual key size.
  if (!encryption || !(await encryption.encrypt('backup key validation').catch((): null => null))) {
    throw setupErrors.missingBackupEncryptionKey();
  }
  if (!(await HubIdentityStore.load(identity).catch((): null => null))) {
    throw setupErrors.missingBackupIdentity();
  }
  return encryption;
}

/** Checks all supported encrypted settings with the post-restore key on a read-only staged database. */
async function validateBackupSettings(file: string, encryption: Encryption): Promise<void> {
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({
      /** Opens the existing staged SQLite database read-only for backup validation. */
      database: async (): Promise<Sqlite.Database> =>
        new Sqlite(file, {
          readonly: true,
          fileMustExist: true,
        }),
    }),
  });
  try {
    const { rows } = await sql`SELECT 1 FROM sqlite_schema WHERE type = ${'table'} AND name = ${'settings'}`.execute(
      db,
    );
    if (rows.length === 0) {
      return;
    }
    const settings = new SettingsRepository(db);
    const integrations = new Integrations(settings, encryption);
    try {
      await new HubSettingsStore(settings, encryption).find();
      for (const name of integrationNames) {
        await integrations.find(name);
      }
    } catch {
      throw setupErrors.backupSettingsUnreadable();
    }
  } finally {
    await db.destroy();
  }
}

/** Purges only the staged database and closes its journal before the atomic file swap. */
async function invalidateRestoredSessions(file: string): Promise<void> {
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new Sqlite(file, { fileMustExist: true }) }),
  });

  try {
    await ConsoleSessionRepository.invalidateRestored(db);
  } finally {
    await db.destroy();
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
    throw setupErrors.unsupportedBackupFormat();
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
    const database = join(stage, HUB_DATABASE_FILENAME);
    const staged = new Map([[paths.database, database]]);
    let encryption: Encryption;
    if (files) {
      const encryptionKey = join(stage, HUB_ENCRYPTION_KEY_FILENAME);
      const identity = join(stage, HUB_IDENTITY_FILENAME);
      for (const [name, content] of Object.entries(files)) {
        await writeFile(join(stage, name), Buffer.from(content, 'base64'), {
          flag: 'wx',
          mode: fileSystemModes.ownerOnlyFileMode,
        });
      }
      encryption = await validateKeys(encryptionKey, identity);
      staged.set(paths.encryptionKey, encryptionKey);
      staged.set(paths.identity, identity);
    } else {
      encryption = await validateKeys(paths.encryptionKey, paths.identity);
      try {
        await readRestoreSource(format, () => snapshotDatabase(source, database));
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          (error.code === databaseErrorCodes.sqliteCorrupt || error.code === databaseErrorCodes.sqliteNotDatabase)
        ) {
          throw dbErrors.damagedBackup();
        }
        throw error;
      }
    }

    validateDatabase(database);
    await validateBackupSettings(database, encryption);

    await invalidateRestoredSessions(database);

    await requireStopped(paths.ownerSocket);
    const saved = await restoreFiles(paths.backups, destinations, staged, replace);

    await recordOfflineChange(paths, setupAuditEvents.backupRestored, {
      format: format.slice(1),
      replaced: saved !== null,
    });
    return saved;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
