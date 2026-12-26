import { chmod, lstat, mkdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { backupErrors } from './backup-errors.ts';
import { backupTimestamp } from './backup-format.ts';
import { fileSystemErrorCodes, fileSystemModes } from './file-system-constants.ts';

/** Checks for an entry without following dangling symlinks. */
export async function fileExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.notFound) {
      return false;
    }
    throw error;
  }
}

/** Creates a private directory for backup artifacts and staging. */
export async function makeBackupDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: fileSystemModes.ownerOnlyDirectoryMode });
  const stat = await lstat(path);
  if (!stat.isDirectory()) {
    throw backupErrors.backupPathNotDirectory();
  }
  await chmod(path, fileSystemModes.ownerOnlyDirectoryMode);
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
      throw backupErrors.restoreTargetNotFile(basename(path));
    }
    existing.push(path);
  }
  if (existing.length > 0 && !replace) {
    throw backupErrors.replaceRequired();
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
    await mkdir(saved, { mode: fileSystemModes.ownerOnlyDirectoryMode });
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
      throw backupErrors.rollbackFailed([error, ...failures], saved ?? backupDir);
    }
    if (saved) {
      await rm(saved, { recursive: true, force: true });
    }
    throw error;
  }
  return saved;
}
