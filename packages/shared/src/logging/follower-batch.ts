import { constants } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { z } from 'zod';
import { isMissingFile, type LogType, logTimestampSchema } from './daily-file.ts';
import { LINE_FEED_BYTE, loggingLimits } from './logging-constants.ts';
import { loggingErrors } from './logging-errors.ts';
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

export interface LogBatch {
  entries: LogFollowerEntry[];
  offset: number;
  partial: boolean;
  damaged: number;
  oversized: { offset: number; sizeBytes: number }[];
}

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
      throw loggingErrors.dailyLogNotRegularFile();
    }
    const offset = savedOffset <= info.size ? savedOffset : 0;
    const batch: LogBatch = { entries: [], offset, partial: false, damaged: 0, oversized: [] };
    let position = offset;
    let parts: Buffer[] = [];
    let lineBytes = 0;
    let batchBytes = 0;
    let lines = 0;
    while (position < info.size) {
      const buffer = Buffer.allocUnsafe(Math.min(loggingLimits.readChunkBytes, info.size - position));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      if (!bytesRead) {
        break;
      }
      const chunk = buffer.subarray(0, bytesRead);
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(LINE_FEED_BYTE, start);
        const end = newline === -1 ? chunk.length : newline + 1;
        const part = chunk.subarray(start, end);
        lineBytes += part.length;
        if (lineBytes <= limits.maxBytes) {
          parts.push(part);
        } else {
          parts = [];
        }
        if (newline === -1) {
          break;
        }

        if (lineBytes > limits.maxBytes) {
          batch.oversized.push({ offset: batch.offset, sizeBytes: lineBytes });
        } else {
          const entry = parseFollowerLine(type, Buffer.concat(parts, lineBytes));
          if (entry) {
            if (batchBytes + lineBytes > limits.maxBytes) {
              return batch;
            }
            batch.entries.push(entry);
            batchBytes += lineBytes;
          } else {
            batch.damaged += 1;
          }
        }
        batch.offset = position + end;
        lines += 1;
        if (lines === limits.maxLines || batchBytes === limits.maxBytes) {
          return batch;
        }
        parts = [];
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
