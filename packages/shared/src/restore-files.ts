import { chmod, lstat, mkdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { backupTimestamp } from './backup-format.ts';

/** Checks for an entry without following dangling symlinks. */
export async function fileExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

/** Creates a private directory for backup artifacts and staging. */
export async function makeBackupDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory()) {
    throw new Error('The backup directory is not a directory.');
  }
  await chmod(path, 0o700);
}

/** Validates replacement policy without changing any destination. */
export async function checkRestoreTargets(destinations: readonly string[], replace: boolean): Promise<string[]> {
  const existing: string[] = [];
  for (const path of destinations) {
    if (!(await fileExists(path))) {
      continue;
    }
    const stat = await lstat(path);
    if (!stat.isFile() && !stat.isSymbolicLink()) {
      throw new Error(`Cannot replace ${basename(path)} because it is not a file.`);
    }
    existing.push(path);
  }
  if (existing.length > 0 && !replace) {
    throw new Error('Data already exists. Add --replace to save the old files and restore this backup.');
  }
  return existing;
}

/** Moves old files aside, then installs validated staged files. Reverses completed moves on failure. */
export async function restoreFiles(
  backupDir: string,
  destinations: readonly string[],
  staged: ReadonlyMap<string, string>,
  replace: boolean,
  notify?: () => Promise<void>,
): Promise<string | null> {
  const existing = await checkRestoreTargets(destinations, replace);
  const saved = existing.length ? join(backupDir, `before-restore-${backupTimestamp()}`) : null;
  if (saved) {
    await mkdir(saved, { mode: 0o700 });
  }
  const completed: [string, string][] = [];
  // Old sidecars can never be present when the restored SQLite database is installed.
  try {
    if (saved) {
      for (const path of existing) {
        const previous = join(saved, basename(path));
        await rename(path, previous);
        completed.push([path, previous]);
      }
    }
    for (const [path, temporary] of staged) {
      await rename(temporary, path);
      completed.push([temporary, path]);
    }
    await notify?.();
  } catch (error) {
    const failures: unknown[] = [];
    for (const [from, to] of completed.reverse()) {
      try {
        await rename(to, from);
      } catch (cause) {
        failures.push(cause);
      }
    }
    if (failures.length) {
      throw new AggregateError(
        [error, ...failures],
        `Restore rollback failed. Check the old files in ${saved ?? backupDir}.`,
      );
    }
    if (saved) {
      await rm(saved, { recursive: true, force: true });
    }
    throw error;
  }
  return saved;
}
