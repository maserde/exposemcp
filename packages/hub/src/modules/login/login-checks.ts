/** Shares a single provider check per login until its write or failure completes. */
export class LoginChecks {
  private readonly running = new Map<string, Promise<boolean>>();

  /** Releases the entry on every outcome so an outage can be retried. */
  async run(loginId: string, check: () => Promise<boolean>): Promise<boolean> {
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
