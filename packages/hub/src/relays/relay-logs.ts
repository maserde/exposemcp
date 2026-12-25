import { appendLogLine, type LogEntry } from '@mcp-platform/shared';

const MAX_DAILY_BYTES = 200 * 1024 * 1024;

/**
 * Saves log lines of the Relays next to the logs of the Hub (BE-34).
 * A Relay is not trusted here: the Hub sets the Relay ID, uses its own date for the file, and limits the size. So a
 * Relay cannot write in the name of another one, into a file that the cleanup never reaches, or fill the disk.
 */
export class RelayLogs {
  readonly #dir: string;
  readonly #maxDailyBytes: number;
  #date = '';
  readonly #savedBytes = new Map<string, number>();

  constructor(dir: string, maxDailyBytes = MAX_DAILY_BYTES) {
    this.#dir = dir;
    this.#maxDailyBytes = maxDailyBytes;
  }

  /** Throws when the limit of the day is reached. The Relay keeps its lines, and tries again later. */
  save(relayId: string, entries: LogEntry[]): void {
    const now = new Date().toISOString();
    if (this.#date !== now.slice(0, 10)) {
      this.#date = now.slice(0, 10);
      this.#savedBytes.clear();
    }
    const lines = entries.map((entry) => JSON.stringify({ ...entry, service: 'relay', relayId }));
    const savedBytes = lines.reduce((sum, line) => sum + Buffer.byteLength(line), this.#savedBytes.get(relayId) ?? 0);
    if (savedBytes > this.#maxDailyBytes) {
      throw new Error(`The Relay sent more than ${this.#maxDailyBytes} bytes of logs today.`);
    }
    for (const line of lines) {
      appendLogLine(this.#dir, 'relay', now, line);
    }
    this.#savedBytes.set(relayId, savedBytes);
  }
}
