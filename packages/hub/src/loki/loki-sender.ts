import type { LogEntry } from '@exposemcp/shared';
import { createLokiPush, type LokiConfig, type LokiStream } from './loki-push.ts';

export type { LokiConfig } from './loki-push.ts';

type SkipEvent = 'loki_old_entries_skipped' | 'loki_unreadable_entries_skipped';

interface EncryptedInputs {
  time: string;
  requestId: string;
  mcp: string;
  tool: string;
  inputs: string;
}

type LokiEntry = { type: 'app' | 'audit'; entry: LogEntry } | { type: 'audit-inputs'; entry: EncryptedInputs };

type Push = ReturnType<typeof createLokiPush>;
interface LokiInputReader {
  decrypt: (text: string) => Promise<string>;
}
type LokiSender = (entries: readonly LokiEntry[]) => Promise<void>;
interface Sample {
  stream: Record<string, string>;
  value: [string, string];
}

/** Converts a UTC ISO timestamp without passing its fractional seconds through a number. */
function timestampNs(time: string): string {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?Z$/.exec(time);
  const milliseconds = match && match[0] === time ? Date.parse(`${match[1]}:${match[2] ?? '00'}Z`) : NaN;
  if (!Number.isFinite(milliseconds) || !match) {
    throw new Error('A Loki entry has an invalid UTC timestamp.');
  }
  return (BigInt(milliseconds) * 1_000_000n + BigInt((match[3] ?? '').padEnd(9, '0'))).toString();
}

/** Groups by a fixed label allowlist and retains input order within a stream. */
function group(samples: readonly Sample[]): LokiStream[] {
  const streams = new Map<string, LokiStream>();
  for (const { stream, value } of samples) {
    const key = JSON.stringify(stream);
    const existing = streams.get(key);
    if (existing) {
      existing.values.push(value);
    } else {
      streams.set(key, { stream, values: [value] });
    }
  }
  return [...streams.values()];
}

const maxStreamSpanNs = 30n * 60n * 1_000_000_000n;

/** Keeps contiguous parts in input order and caps each stream's timestamp span independently. */
function splitSamples(samples: readonly Sample[]): Sample[][] {
  const parts: Sample[][] = [];
  const spans = new Map<string, { oldest: bigint; newest: bigint }>();
  let part: Sample[] = [];
  for (const sample of samples) {
    const key = JSON.stringify(sample.stream);
    const timestamp = BigInt(sample.value[0]);
    const span = spans.get(key);
    if (span && (timestamp - span.oldest > maxStreamSpanNs || span.newest - timestamp > maxStreamSpanNs)) {
      parts.push(part);
      part = [];
      spans.clear();
    }
    const current = spans.get(key);
    spans.set(key, {
      oldest: current && current.oldest < timestamp ? current.oldest : timestamp,
      newest: current && current.newest > timestamp ? current.newest : timestamp,
    });
    part.push(sample);
  }
  if (part.length > 0) {
    parts.push(part);
  }
  return parts;
}

/** Isolates expired samples on a 400 so a mixed batch does not lose fresh entries. */
async function pushSamples(push: Push, samples: readonly Sample[]): Promise<number> {
  if ((await push(group(samples))) === 'accepted') {
    return 0;
  }
  if (samples.length === 1) {
    return 1;
  }
  // Loki can partially accept a rejected push. Resending the valid half may duplicate lines.
  const mid = Math.floor(samples.length / 2);
  const left = await pushSamples(push, samples.slice(0, mid));
  return left + (await pushSamples(push, samples.slice(mid)));
}

/** Reports skipped entries outside the daily files the follower reads. */
function warnSkipped(event: SkipEvent, count: number, message: string): void {
  if (count > 0) {
    process.stderr.write(`${JSON.stringify({ level: 'warn', event, count, message })}\n`);
  }
}

/** Builds a follower sender that skips unreadable local inputs but propagates delivery failures. */
export function createLokiSender(config: LokiConfig, { decrypt }: LokiInputReader): LokiSender {
  const push = createLokiPush(config);
  return async (entries: readonly LokiEntry[]): Promise<void> => {
    if (entries.length === 0) {
      return;
    }
    const samples: Sample[] = [];
    let unreadableCount = 0;
    for (const record of entries) {
      const { type, entry } = record;
      const timestamp = timestampNs(entry.time);
      if (record.type === 'audit-inputs') {
        let inputs: string;
        try {
          inputs = await decrypt(record.entry.inputs);
        } catch {
          unreadableCount++;
          continue;
        }
        const stream = { service: 'hub', type, level: 'info', mcp: record.entry.mcp };
        samples.push({ stream, value: [timestamp, JSON.stringify({ ...record.entry, inputs })] });
      } else {
        const { service, level, mcp } = record.entry;
        const stream: Record<string, string> = { service, type, level };
        if (type === 'audit' && mcp !== undefined) {
          stream.mcp = mcp;
        }
        samples.push({ stream, value: [timestamp, JSON.stringify(entry)] });
      }
    }
    const parts = splitSamples(samples);
    let count = 0;
    for (const part of parts) {
      count += await pushSamples(push, part);
    }
    warnSkipped('loki_old_entries_skipped', count, 'Skipped entries too old for Loki');
    warnSkipped(
      'loki_unreadable_entries_skipped',
      unreadableCount,
      'Skipped audit inputs that could not be decrypted for Loki',
    );
  };
}

/** Checks the endpoint and login by writing one harmless log line to a separate stream. */
export async function testLoki(config: LokiConfig): Promise<void> {
  const time = new Date().toISOString();
  const service = 'loki-check';
  const level = 'info';
  const line = { time, service, level, event: 'loki_connection_test', message: 'Loki connection test' };
  const push = createLokiPush(config);
  const result = await push([
    { stream: { service, type: 'app', level }, values: [[timestampNs(time), JSON.stringify(line)]] },
  ]);
  if (result === 'too_old') {
    throw new Error('Loki rejected the current probe timestamp as too old. Check the Hub and Loki clocks.');
  }
}
