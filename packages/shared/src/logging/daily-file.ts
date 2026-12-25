import { closeSync, constants, fchmodSync, fstatSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

export const logTypeSchema = z.enum(['app', 'audit', 'audit-inputs', 'relay']);
export type LogType = z.infer<typeof logTypeSchema>;

const dateSchema = z.iso.date();
export const logTimestampSchema = z.iso.datetime().refine((time) => !/\.\d{10}/.test(time));
const dailyName = /^(app|audit-inputs|audit|relay)-(\d{4}-\d{2}-\d{2})\.log$/;
const ownerOnly = 0o600;

/** Recognizes only exact daily log names with valid calendar dates. */
export function parseDailyLogName(name: string): { type: LogType; date: string } | undefined {
  const match = dailyName.exec(name);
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
    throw new Error('The log entry time must be an ISO timestamp in UTC, at most nanosecond precision.');
  }
  const date = time.slice(0, 10);
  const newline = line.indexOf('\n');
  if (!line || (newline !== -1 && newline !== line.length - 1)) {
    throw new Error('A log entry must contain exactly one JSON line.');
  }
  const flags =
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(join(dir, `${type}-${date}.log`), flags, ownerOnly);
  try {
    const file = fstatSync(fd);
    if (!file.isFile()) {
      throw new Error('The daily log path is not a regular file.');
    }
    if ((file.mode & 0o777) !== ownerOnly) {
      fchmodSync(fd, ownerOnly);
    }
    writeFileSync(fd, newline === -1 ? `${line}\n` : line);
  } finally {
    closeSync(fd);
  }
}

/** Detects a file deleted between listing and opening or removing it. */
export function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
