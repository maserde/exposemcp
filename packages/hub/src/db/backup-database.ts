import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { backupTimestamp, fileExists, makeBackupDirectory } from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';
import { DEFAULT_MIGRATION_LOCK_TABLE, DEFAULT_MIGRATION_TABLE } from 'kysely/migration';
import type { Logger } from 'pino';
import type { HubPaths } from '../paths.ts';
import { openDatabase } from './database.ts';
import { migrateToLatest, migrationNames } from './migrate.ts';

const DAILY = /^daily-\d{4}-\d{2}-\d{2}\.sqlite$/;
const BEFORE_UPDATE = /^before-update-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.sqlite$/;
const RETENTION = 7;
const HOUR_MS = 60 * 60_000;

type BackupLogger = Pick<Logger, 'info' | 'error'>;

/** Snapshots a live or stopped SQLite database, including committed WAL transactions. */
export async function snapshotDatabase(source: string, destination: string): Promise<void> {
  const db = new Sqlite(source, { readonly: true, fileMustExist: true });
  try {
    await db.backup(destination);
  } finally {
    db.close();
  }
  await chmod(destination, 0o600);
  const snapshot = new Sqlite(destination, { fileMustExist: true });
  try {
    // A snapshot must be usable without any sidecar files, even on read-only media.
    snapshot.pragma('journal_mode = DELETE');
  } finally {
    snapshot.close();
  }
}

/** Publishes a snapshot only after SQLite has finished writing it. */
async function publishSnapshot(source: string, destination: string): Promise<void> {
  const dir = await mkdtemp(join(dirname(destination), '.sqlite-'));
  try {
    const temp = join(dir, 'snapshot.sqlite');
    await snapshotDatabase(source, temp);
    await rename(temp, destination);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Keeps the newest files in just the requested backup family. */
async function pruneBackups(dir: string, pattern: RegExp): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  const old = entries
    .filter((entry) => entry.isFile() && pattern.test(entry.name))
    .map(({ name }) => name)
    .sort()
    .reverse()
    .slice(RETENTION);
  for (const name of old) {
    await rm(join(dir, name), { force: true });
  }
}

/** Creates today's UTC snapshot if it is missing, and applies daily retention. */
export async function backUpDaily(paths: HubPaths, logger: BackupLogger, now = new Date()): Promise<void> {
  const file = join(paths.backups, `daily-${now.toISOString().slice(0, 10)}.sqlite`);
  const requestId = randomUUID();
  try {
    await makeBackupDirectory(paths.backups);
    if (!(await fileExists(file))) {
      logger.info({ event: 'daily_backup_started', requestId }, 'Creating the daily database backup');
      await publishSnapshot(paths.database, file);
      logger.info({ event: 'daily_backup_created', requestId }, 'Created the daily database backup');
    }
    await pruneBackups(paths.backups, DAILY);
  } catch (error) {
    logger.error({ event: 'daily_backup_failed', requestId, error }, 'Could not complete the daily database backup');
  }
}

/** Schedules daily checks with no overlap and waits for an in-flight snapshot on shutdown. */
export function scheduleDailyBackups(paths: HubPaths, logger: BackupLogger): () => Promise<void> {
  let active: Promise<void> | undefined;
  const timer = setInterval(() => {
    active ??= backUpDaily(paths, logger).finally(() => {
      active = undefined;
    });
  }, HOUR_MS);
  return async () => {
    clearInterval(timer);
    await active;
  };
}

/** Reads applied migration names without creating or changing any tables. */
function appliedMigrations(db: Sqlite.Database): string[] {
  const exists = db
    .prepare('SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?')
    .get('table', DEFAULT_MIGRATION_TABLE);
  if (!exists) {
    return [];
  }
  return db
    .prepare<[], { name: string }>(`SELECT name FROM ${DEFAULT_MIGRATION_TABLE} ORDER BY name`)
    .all()
    .map(({ name }) => name);
}

/** Rejects newer or out-of-order migration histories before opening the database for writes. */
function checkMigrations(applied: string[]): void {
  const known = migrationNames();
  if (applied.some((name) => !known.includes(name))) {
    throw new Error('The database contains unknown migrations. Use a newer version of the Hub.');
  }
  if (applied.some((name, index) => name !== known[index])) {
    throw new Error('The database migration history is incomplete or out of order.');
  }
}

/** Determines whether an existing database has both pending migrations and application rows. */
function needsUpdateBackup(db: Sqlite.Database): boolean {
  const applied = appliedMigrations(db);
  checkMigrations(applied);
  if (applied.length === migrationNames().length) {
    return false;
  }
  const tables = db
    .prepare<[string, string], { name: string }>(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT IN (?, ?)",
    )
    .all(DEFAULT_MIGRATION_TABLE, DEFAULT_MIGRATION_LOCK_TABLE);
  return tables.some(
    ({ name }) => db.prepare(`SELECT 1 FROM "${name.replaceAll('"', '""')}" LIMIT 1`).get() !== undefined,
  );
}

/** Saves pre-update data before any writable connection or migration is opened. */
async function backUpBeforeUpdate(paths: HubPaths, logger: BackupLogger): Promise<void> {
  if (!(await fileExists(paths.database))) {
    return;
  }
  const source = new Sqlite(paths.database, { readonly: true, fileMustExist: true });
  let needed: boolean;
  try {
    needed = needsUpdateBackup(source);
  } finally {
    source.close();
  }
  if (!needed) {
    return;
  }
  const requestId = randomUUID();
  try {
    logger.info({ event: 'before_update_backup_started', requestId }, 'Creating a database backup before migrations');
    await makeBackupDirectory(paths.backups);
    await publishSnapshot(paths.database, join(paths.backups, `before-update-${backupTimestamp()}.sqlite`));
  } catch (error) {
    logger.error(
      { event: 'before_update_backup_failed', requestId, error },
      'Could not back up the database before migrations',
    );
    throw new Error(
      `Could not back up the database before migrations. The database was not changed. ${error instanceof Error ? error.message : ''}`.trim(),
      { cause: error },
    );
  }
  logger.info({ event: 'before_update_backup_created', requestId }, 'Created a database backup before migrations');
  try {
    await pruneBackups(paths.backups, BEFORE_UPDATE);
  } catch (error) {
    logger.error(
      { event: 'before_update_backup_cleanup_failed', requestId, error },
      'Could not remove old pre-migration backups',
    );
  }
}

/** Opens and migrates the on-disk database through the same gate for startup and offline setup. */
export async function migrateHubDatabase(
  paths: HubPaths,
  logger: BackupLogger,
): Promise<ReturnType<typeof openDatabase>> {
  await backUpBeforeUpdate(paths, logger);
  const db = openDatabase(paths.database);
  try {
    await migrateToLatest(db);
    return db;
  } catch (error) {
    await db.destroy();
    throw error;
  }
}

/** Checks a standalone staged database without ever running migrations. */
export function validateDatabase(file: string): void {
  const damaged = 'The backup database is damaged or is not a SQLite database.';
  let db: Sqlite.Database;
  try {
    db = new Sqlite(file, { readonly: true, fileMustExist: true });
  } catch {
    throw new Error(damaged);
  }
  try {
    let integrity: unknown;
    try {
      db.pragma('temp_store = MEMORY');
      integrity = db.pragma('integrity_check', { simple: true });
    } catch {
      throw new Error(damaged);
    }
    if (integrity !== 'ok') {
      throw new Error(damaged);
    }
    let applied: string[];
    try {
      applied = appliedMigrations(db);
    } catch {
      throw new Error('The backup database has an invalid migration history.');
    }
    if (applied.length === 0) {
      throw new Error('The backup database is not a migrated Hub database.');
    }
    checkMigrations(applied);
  } finally {
    db.close();
  }
}
