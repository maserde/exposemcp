import { randomUUID } from 'node:crypto';
import { open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { z } from 'zod';
import { fileLockLimits, fileSystemErrorCodes, fileSystemModes } from './file-system-constants.ts';
import { privateFileErrors } from './private-file-errors.ts';

/** Creates a file that only the owner can read. It fails if the file exists, so a key is never replaced by accident (BE-27). */
export async function createPrivateFile(file: string, data: unknown): Promise<void> {
  await writeFile(file, JSON.stringify(data), {
    mode: fileSystemModes.ownerOnlyFileMode,
    flag: 'wx',
    flush: true,
  });
}

/** Replaces the private file in one step. After it returns, the new content also survives a power loss. */
export async function replacePrivateFile(file: string, data: unknown): Promise<void> {
  const next = `${file}.${randomUUID()}.next`;
  try {
    await createPrivateFile(next, data);
    await rename(next, file);
    await syncDirectory(dirname(file));
  } finally {
    await rm(next, { force: true });
  }
}

/** Makes a rename in this directory survive a power loss. Windows cannot open a directory for this. */
async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === 'win32') {
    return;
  }
  const handle = await open(directory);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Runs a read and write of a file that several processes change, one at a time, so that no change is lost. */
export async function withFileLock<T>(file: string, action: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  const deadline = performance.now() + fileLockLimits.waitMs;
  while (!(await createLock(lock))) {
    if (performance.now() > deadline) {
      throw privateFileErrors.lockedFile(file, lock);
    }
    await sleep(fileLockLimits.retryMs);
  }
  try {
    return await action();
  } finally {
    await rm(lock, { force: true });
  }
}

/** Returns false if another process has the lock. */
async function createLock(lock: string): Promise<boolean> {
  try {
    await writeFile(lock, '', { mode: fileSystemModes.ownerOnlyFileMode, flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.alreadyExists) {
      return false;
    }
    throw error;
  }
}

/** Returns null if the file does not exist. A damaged file is an error, and the message never contains its content. */
export async function readPrivateFile<T>(file: string, schema: z.ZodType<T>): Promise<T | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.notFound) {
      return null;
    }
    throw error;
  }
  const parsed = schema.safeParse(parseJson(text));
  if (!parsed.success) {
    throw privateFileErrors.damagedFile(file);
  }
  return parsed.data;
}

/** Parses private file JSON, returning undefined for invalid text so schema validation can reject it. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
