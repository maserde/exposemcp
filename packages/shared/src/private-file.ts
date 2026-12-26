import { readFile, rename, writeFile } from 'node:fs/promises';
import type { z } from 'zod';
import { fileSystemErrorCodes, fileSystemModes } from './file-system-constants.ts';
import { privateFileErrors } from './private-file-errors.ts';

/** Creates a file that only the owner can read. It fails if the file exists, so a key is never replaced by accident (BE-27). */
export async function createPrivateFile(file: string, data: unknown): Promise<void> {
  await writeFile(file, JSON.stringify(data), { mode: fileSystemModes.ownerOnlyFileMode, flag: 'wx' });
}

/** Replaces the private file by rename after writing its new contents to a separate path. */
export async function replacePrivateFile(file: string, data: unknown): Promise<void> {
  const next = `${file}.next`;
  await writeFile(next, JSON.stringify(data), { mode: fileSystemModes.ownerOnlyFileMode });
  await rename(next, file);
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
