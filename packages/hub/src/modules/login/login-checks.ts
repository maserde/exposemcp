import { SECOND_MS } from '@exposemcp/shared';

/** Compares provider evidence with the entry at the whole-second precision of login claims. */
export function coversUserEntry(confirmedAtMs: number | null, createdAt: string): boolean {
  const createdSecond = Math.floor(Date.parse(createdAt) / SECOND_MS) * SECOND_MS;

  return confirmedAtMs !== null && confirmedAtMs >= createdSecond;
}

/** Shares a single provider check per login until its write or failure completes. */
export class LoginChecks<Result = boolean> {
  private readonly running = new Map<string, Promise<Result>>();

  /** Releases the entry on every outcome so an outage can be retried. */
  async run(loginId: string, check: () => Promise<Result>): Promise<Result> {
    const pending = this.running.get(loginId);
    if (pending) {
      return pending;
    }

    const result = check();
    this.running.set(loginId, result);

    try {
      return await result;
    } finally {
      this.running.delete(loginId);
    }
  }
}
