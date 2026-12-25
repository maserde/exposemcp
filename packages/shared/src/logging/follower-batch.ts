import { constants } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { basename } from 'node:path';
import { z } from 'zod';
import { isMissingFile, type LogType, logTimestampSchema } from './daily-file.ts';
import { type LogEntry, logEntrySchema } from './reader.ts';

const auditInputsSchema = z.object({
  time: logTimestampSchema,
  requestId: z.string(),
  mcp: z.string(),
  tool: z.string(),
  inputs: z.string(),
});

export type LogFollowerEntry =
  | { type: Exclude<LogType, 'audit-inputs'>; entry: LogEntry }
  | { type: 'audit-inputs'; entry: z.infer<typeof auditInputsSchema> };

export interface LogBatchLimits {
  maxLines: number;
  maxBytes: number;
}

interface LogBatch {
  entries: LogFollowerEntry[];
  offset: number;
  partial: boolean;
  damaged: number;
}

const chunkSize = 16 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Validates complete JSON lines without putting their text in a diagnostic. */
function parseFollowerLine(type: LogType, bytes: Buffer): LogFollowerEntry | undefined {
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(bytes));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) {
      return undefined;
    }
    throw error;
  }
  if (type === 'audit-inputs') {
    const parsed = auditInputsSchema.safeParse(value);
    return parsed.success ? { type, entry: parsed.data } : undefined;
  }
  const parsed = logEntrySchema.safeParse(value);
  return parsed.success ? { type, entry: parsed.data } : undefined;
}

/** Reads bounded chunks up to the current EOF; only LF-terminated lines advance the offset. */
export async function readLogBatch(
  path: string,
  type: LogType,
  savedOffset: number,
  limits: LogBatchLimits,
): Promise<LogBatch | null> {
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (isMissingFile(error)) {
      return null;
    }
    throw error;
  }
  try {
    const info = await file.stat();
    if (!info.isFile()) {
      throw new Error('The daily log path is not a regular file.');
    }
    const offset = savedOffset <= info.size ? savedOffset : 0;
    const batch: LogBatch = { entries: [], offset, partial: false, damaged: 0 };
    let position = offset;
    let parts: Buffer[] = [];
    let firstToken: number | undefined;
    let lineBytes = 0;
    let batchBytes = 0;
    let lines = 0;
    while (position < info.size) {
      const buffer = Buffer.allocUnsafe(Math.min(chunkSize, info.size - position));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      if (!bytesRead) {
        break;
      }
      const chunk = buffer.subarray(0, bytesRead);
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start);
        const end = newline === -1 ? chunk.length : newline + 1;
        const part = chunk.subarray(start, end);
        lineBytes += part.length;
        firstToken ??= part.find((byte) => byte !== 9 && byte !== 10 && byte !== 13 && byte !== 32);
        if (lineBytes <= limits.maxBytes) {
          parts.push(part);
        } else {
          parts = [];
        }
        if (newline === -1) {
          break;
        }

        // An oversized JSON object may be valid. Keep its cursor so it can be retried with a larger limit.
        const isObject = firstToken === 123;
        if (isObject && lineBytes > limits.maxBytes) {
          if (batch.offset !== offset) {
            return batch;
          }
          throw new Error(
            `Log line at byte ${batch.offset} of ${basename(path)} exceeds maxBytes (${limits.maxBytes}). Increase the follower batch byte limit.`,
          );
        }
        const entry = isObject ? parseFollowerLine(type, Buffer.concat(parts, lineBytes)) : undefined;
        if (entry) {
          if (batchBytes + lineBytes > limits.maxBytes) {
            return batch;
          }
          batch.entries.push(entry);
          batchBytes += lineBytes;
        } else {
          batch.damaged += 1;
        }
        batch.offset = position + end;
        lines += 1;
        if (lines === limits.maxLines || batchBytes === limits.maxBytes) {
          return batch;
        }
        parts = [];
        firstToken = undefined;
        lineBytes = 0;
        start = end;
      }
      position += bytesRead;
    }
    batch.partial = lineBytes > 0;
    return batch;
  } finally {
    await file.close();
  }
}
