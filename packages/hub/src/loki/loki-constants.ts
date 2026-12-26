import type { LogEvent } from '@exposemcp/shared';

export const lokiLogEvents = {
  oldEntriesSkipped: { event: 'loki_old_entries_skipped', message: 'Skipped entries too old for Loki' },
  unreadableEntriesSkipped: {
    event: 'loki_unreadable_entries_skipped',
    message: 'Skipped audit inputs that could not be decrypted for Loki',
  },
  connectionTest: { event: 'loki_connection_test', message: 'Loki connection test' },
} as const satisfies Record<string, LogEvent>;

export const LOKI_PUSH_TIMEOUT_MS = 10_000;

export const LOKI_ERROR_BODY_MAX_BYTES = 16 * 1024;

export const LOKI_MAX_STREAM_SPAN_NS = 30n * 60n * 1_000_000_000n;

export const LOKI_PUSH_PATH = '/loki/api/v1/push';

export const NANOSECONDS_PER_MILLISECOND = 1_000_000n;
export const LOKI_TIMESTAMP_FRACTION_DIGITS = 9;
