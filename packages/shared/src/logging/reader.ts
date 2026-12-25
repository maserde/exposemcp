import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';

const dailyFile = /^app-\d{4}-\d{2}-\d{2}\.log$/;
const logEntrySchema = z.looseObject({
  time: z.iso.datetime(),
  level: z.string(),
  service: z.string(),
  message: z.string(),
  event: z.string().optional(),
  requestId: z.string().optional(),
  relayId: z.string().optional(),
  mcp: z.string().optional(),
  durationMs: z.number().optional(),
  error: z.unknown().optional(),
});

export type LogEntry = z.infer<typeof logEntrySchema>;

/** Skips malformed JSON and entries with the wrong shape. */
function parseLine(line: string): LogEntry | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
  const parsed = logEntrySchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Streams daily app logs and sorts only the entries for the requested ID. */
export async function findLogsByRequestId(dir: string, requestId: string): Promise<LogEntry[]> {
  const matches: LogEntry[] = [];
  const files = await readdir(dir, { withFileTypes: true });
  for (const file of files) {
    if (!file.isFile() || !dailyFile.test(file.name)) {
      continue;
    }
    const input = createReadStream(join(dir, file.name), { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        const entry = parseLine(line);
        if (entry?.requestId === requestId) {
          matches.push(entry);
        }
      }
    } finally {
      lines.close();
      input.destroy();
    }
  }
  return matches.sort((left, right) => Date.parse(left.time) - Date.parse(right.time));
}
