import { readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isMissingFile, type LogType, logTypeSchema, parseDailyLogName } from './daily-file.ts';
import { loggingErrors } from './logging-errors.ts';

export type LogRetention = Readonly<Record<LogType, number>>;

/** Deletes regular daily files dated before UTC today minus the retention days for their type. */
export async function deleteOldLogs(dir: string, retention: LogRetention, now: Date): Promise<string[]> {
  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);
  const cutoffs: Record<LogType, number> = logTypeSchema.options.reduce(
    (dates, type) => {
      const days = retention[type];
      if (!Number.isSafeInteger(days) || days < 0) {
        throw loggingErrors.invalidRetentionDays(type);
      }
      const cutoff = new Date(today).setUTCDate(today.getUTCDate() - days);
      if (!Number.isFinite(cutoff)) {
        throw loggingErrors.invalidRetentionCutoff(type);
      }
      dates[type] = cutoff;
      return dates;
    },
    {} as Record<LogType, number>,
  );

  const deleted: string[] = [];
  for (const file of await readdir(dir, { withFileTypes: true })) {
    const log = file.isFile() ? parseDailyLogName(file.name) : undefined;
    if (!log || Date.parse(log.date) >= cutoffs[log.type]) {
      continue;
    }
    try {
      await unlink(join(dir, file.name));
      deleted.push(file.name);
    } catch (error) {
      if (!isMissingFile(error)) {
        throw error;
      }
    }
  }
  return deleted.sort();
}
