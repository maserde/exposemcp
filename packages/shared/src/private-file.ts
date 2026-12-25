import { readFile, rename, writeFile } from 'node:fs/promises';
import type { z } from 'zod';

const OWNER_ONLY = 0o600;

/** Creates a file that only the owner can read. It fails if the file exists, so a key is never replaced by accident (BE-27). */
export async function createPrivateFile(file: string, data: unknown): Promise<void> {
  await writeFile(file, JSON.stringify(data), { mode: OWNER_ONLY, flag: 'wx' });
}

/** Replaces the whole content in one step, so a crash never leaves a damaged or half-changed file. */
export async function replacePrivateFile(file: string, data: unknown): Promise<void> {
  const next = `${file}.next`;
  await writeFile(next, JSON.stringify(data), { mode: OWNER_ONLY });
  await rename(next, file);
}

/** Returns null if the file does not exist. A damaged file is an error, and the message never contains its content. */
export async function readPrivateFile<T>(file: string, schema: z.ZodType<T>): Promise<T | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  const parsed = schema.safeParse(parseJson(text));
  if (!parsed.success) {
    throw new Error(`The file ${file} is damaged`);
  }
  return parsed.data;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
