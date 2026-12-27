import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readPrivateFile, replacePrivateFile } from '@exposemcp/shared/private-file.ts';
import pino from 'pino';
import { z } from 'zod';
import { type DailyLogName, type LogType, logTypeSchema, parseDailyLogName } from './daily-file.ts';
import { type LogBatch, type LogBatchLimits, type LogFollowerEntry, readLogBatch } from './follower-batch.ts';
import { LOG_FOLLOWER_ABORT_ERROR_NAME, loggingLimits, loggingLogEvents } from './logging-constants.ts';
import { loggingErrors } from './logging-errors.ts';

export type { LogFollowerEntry } from './follower-batch.ts';

const checkpointSchema = z
  .partialRecord(logTypeSchema, z.record(z.string(), z.int().nonnegative()))
  .refine((positions) =>
    logTypeSchema.options.every((type) =>
      Object.keys(positions[type] ?? {}).every((file) => parseDailyLogName(file)?.type === type),
    ),
  );
type Positions = z.infer<typeof checkpointSchema>;

export interface LogFollowerConfig extends Partial<LogBatchLimits> {
  dir: string;
  types: readonly LogType[];
  checkpointFile: string;
  send: (entries: readonly LogFollowerEntry[]) => Promise<void>;
  pollIntervalMs?: number;
}

// Never write delivery diagnostics to a daily file the follower could read.
const diagnostics = pino(
  {
    base: { service: 'log-follower' },
    timestamp: pino.stdTimeFunctions.isoTime,
    messageKey: 'message',
    serializers: { error: pino.stdSerializers.errWithCause },
  },
  process.stderr,
);

interface DailyLogFile extends DailyLogName {
  file: string;
}

interface FollowerBatch {
  type: LogType;
  file: string;
  batch: LogBatch;
  files: DailyLogFile[];
}

/** Follows append-only logs in UTC date order and checkpoints acknowledged batches. */
export class LogFollower {
  private readonly config: LogFollowerConfig;
  private readonly limits: LogBatchLimits;
  private readonly interval: number;
  private controller?: AbortController;
  private running?: Promise<void>;

  constructor(config: LogFollowerConfig) {
    this.config = config;
    this.limits = {
      maxLines: config.maxLines ?? loggingLimits.batchLines,
      maxBytes: config.maxBytes ?? loggingLimits.batchBytes,
    };
    this.interval = config.pollIntervalMs ?? loggingLimits.pollIntervalMs;
    for (const [name, value] of Object.entries({ ...this.limits, pollIntervalMs: this.interval })) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw loggingErrors.invalidPositiveInteger(name);
      }
    }
    if (this.interval > loggingLimits.maxPollIntervalMs) {
      throw loggingErrors.pollIntervalTooLong();
    }
  }

  /** Starts polling; a second start does not create another delivery loop. */
  start(): void {
    if (this.running) {
      return;
    }
    this.controller = new AbortController();
    this.running = this.run(this.controller.signal);
  }

  /** Stops waiting and lets the current successful send finish checkpointing. */
  async close(): Promise<void> {
    this.controller?.abort();
    const running = this.running;
    await running;
    if (this.running === running) {
      this.running = undefined;
      this.controller = undefined;
    }
  }

  /** Commits a batch in two steps so a checkpoint failure does not resend in this process. */
  private async run(signal: AbortSignal): Promise<void> {
    const positions = await this.retry(
      'read checkpoint',
      signal,
      async () => (await readPrivateFile(this.config.checkpointFile, checkpointSchema)) ?? {},
    );
    if (!positions) {
      return;
    }
    while (!signal.aborted) {
      const next = await this.retry('read daily logs', signal, () => this.nextBatch(positions));
      if (signal.aborted || next === undefined) {
        return;
      }
      if (!next) {
        await this.wait(this.interval, signal);
        continue;
      }
      const { batch, type, file, files } = next;
      if (batch.entries.length > 0) {
        const sent = await this.retry('send logs', signal, async () => {
          await this.config.send(batch.entries);
          return true;
        });
        if (!sent) {
          return;
        }
      }
      // Keep offsets for retained files: a Relay or a late audit call can append to yesterday's file.
      const present = new Set(files.map((item) => item.file));
      const offsets = Object.fromEntries(Object.entries(positions[type] ?? {}).filter(([name]) => present.has(name)));
      offsets[file] = batch.offset;
      const saved = await this.retry('save checkpoint', signal, async () => {
        await replacePrivateFile(this.config.checkpointFile, { ...positions, [type]: offsets });
        return true;
      });
      if (!saved) {
        return;
      }
      positions[type] = offsets;
      for (const { offset, sizeBytes } of batch.oversized) {
        diagnostics.warn(
          { event: loggingLogEvents.lineOversized.event, file, offset, sizeBytes },
          loggingLogEvents.lineOversized.message,
        );
      }
      if (batch.damaged) {
        diagnostics.warn(
          { event: loggingLogEvents.linesSkipped.event, file, damaged: batch.damaged },
          loggingLogEvents.linesSkipped.message,
        );
      }
    }
  }

  /** A partial tail blocks only its own type until it is completed or the file is removed. */
  private async nextBatch(positions: Positions): Promise<FollowerBatch | null> {
    const files = (await readdir(this.config.dir, { withFileTypes: true }))
      .flatMap((file) => {
        const log = file.isFile() ? parseDailyLogName(file.name) : undefined;
        return log && this.config.types.includes(log.type) ? [{ ...log, file: file.name }] : [];
      })
      .sort((left, right) => left.date.localeCompare(right.date) || left.file.localeCompare(right.file));
    const partial = new Set<LogType>();
    for (const { type, file } of files) {
      if (partial.has(type)) {
        continue;
      }
      const offset = positions[type]?.[file] ?? 0;
      const batch = await readLogBatch(join(this.config.dir, file), type, offset, this.limits);
      if (!batch) {
        continue;
      }
      if (batch.offset !== offset) {
        return { type, file, batch, files };
      }
      if (batch.partial) {
        partial.add(type);
      }
    }
    return null;
  }

  /** Reports one failure and one recovery per retry sequence, not one message per attempt. */
  private async retry<T>(operation: string, signal: AbortSignal, work: () => Promise<T>): Promise<T | undefined> {
    let backoff = this.interval;
    let failed = false;
    do {
      try {
        const result = await work();
        if (failed) {
          diagnostics.info(
            { event: loggingLogEvents.followerRecovered.event, operation },
            loggingLogEvents.followerRecovered.message,
          );
        }
        return result;
      } catch (error) {
        if (!failed) {
          diagnostics.error(
            { event: loggingLogEvents.followerFailed.event, operation, error },
            loggingLogEvents.followerFailed.message,
          );
          failed = true;
        }
        await this.wait(backoff, signal);
        backoff = Math.min(backoff * loggingLimits.backoffFactor, loggingLimits.maxBackoffMs);
      }
    } while (!signal.aborted);
    return undefined;
  }

  /** Cancels only the poll or backoff timer, never an in-flight checkpoint. */
  private async wait(ms: number, signal: AbortSignal): Promise<void> {
    try {
      await delay(ms, undefined, { signal });
    } catch (error) {
      if (!(signal.aborted && error instanceof Error && error.name === LOG_FOLLOWER_ABORT_ERROR_NAME)) {
        throw error;
      }
    }
  }
}
