import { closeSync, constants, fchmodSync, fstatSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileSystemErrorCodes, fileSystemModes } from '@exposemcp/shared/file-system-constants.ts';
import { z } from 'zod';
import { DAILY_LOG_FILENAME_PATTERN } from './logging-constants.ts';
import { loggingErrors } from './logging-errors.ts';

export const logTypeSchema = z.enum(['app', 'audit', 'audit-inputs']);
export type LogType = z.infer<typeof logTypeSchema>;

const dateSchema = z.iso.date();
export const logTimestampSchema = z.iso.datetime().refine((time) => !/\.\d{10}/.test(time));

export interface DailyLogName {
  type: LogType;
  date: string;
}

/** Recognizes only exact daily log names with valid calendar dates. */
export function parseDailyLogName(name: string): DailyLogName | undefined {
  const match = DAILY_LOG_FILENAME_PATTERN.exec(name);
  if (!match || match[0] !== name) {
    return undefined;
  }
  const type = logTypeSchema.parse(match[1]);
  const date = dateSchema.safeParse(match[2]);
  return date.success ? { type, date: date.data } : undefined;
}

/** Appends one already serialized JSON object to the UTC log for its timestamp. */
export function appendLogLine(dir: string, type: LogType, time: string, line: string): void {
  if (!logTimestampSchema.safeParse(time).success) {
    throw loggingErrors.invalidTimestamp();
  }
  const date = time.slice(0, 10);
  const newline = line.indexOf('\n');
  if (!line || (newline !== -1 && newline !== line.length - 1)) {
    throw loggingErrors.invalidJsonLine();
  }
  const flags =
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(join(dir, `${type}-${date}.log`), flags, fileSystemModes.ownerOnlyFileMode);
  try {
    const file = fstatSync(fd);
    if (!file.isFile()) {
      throw loggingErrors.dailyLogNotRegularFile();
    }
    if ((file.mode & fileSystemModes.permissionBitsMask) !== fileSystemModes.ownerOnlyFileMode) {
      fchmodSync(fd, fileSystemModes.ownerOnlyFileMode);
    }
    writeFileSync(fd, newline === -1 ? `${line}\n` : line);
  } finally {
    closeSync(fd);
  }
}

/** Detects a file deleted between listing and opening or removing it. */
export function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === fileSystemErrorCodes.notFound;
}
