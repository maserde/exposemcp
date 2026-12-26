import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LogEntry } from '@exposemcp/shared';

/** Reads the actual audit lines without including encrypted tool-input files. */
export async function readTestAudit(dir: string): Promise<LogEntry[]> {
  const files = (await readdir(dir)).filter((name) => /^audit-\d{4}-\d{2}-\d{2}\.log$/.test(name));
  const logs = await Promise.all(files.map((name) => readFile(join(dir, name), 'utf8')));
  return logs.flatMap((text) =>
    text
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  );
}
