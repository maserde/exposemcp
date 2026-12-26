export interface HealthCheckOptions {
  /** Sends one small request to the MCP. */
  probe: () => Promise<unknown>;
  onDead: (error: unknown) => void;
  intervalMs: number;
}

interface CallOutcome {
  connectionFailed: boolean;
}

/**
 * Checks from time to time if an MCP still answers.
 * A busy MCP can be too slow to answer, so a check never ends the session while a tool call is open.
 */
export class HealthCheck {
  private readonly options: HealthCheckOptions;
  private openCalls = 0;
  /** A call was open during the last check, so its result decides nothing. */
  private repeatWhenIdle = false;
  private running: Promise<void> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(options: HealthCheckOptions) {
    this.options = options;
  }

  schedule(): void {
    if (this.stopped) {
      return;
    }
    this.timer = setTimeout(() => {
      if (this.openCalls > 0) {
        this.repeatWhenIdle = true;
      } else {
        this.check();
      }
    }, this.options.intervalMs);
  }

  callStarted(): void {
    this.openCalls += 1;
    if (this.running) {
      this.repeatWhenIdle = true;
    }
  }

  callEnded({ connectionFailed }: CallOutcome): void {
    this.openCalls -= 1;
    if (connectionFailed || (this.openCalls === 0 && this.repeatWhenIdle)) {
      this.check();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private check(): void {
    if (this.stopped || this.running) {
      return;
    }
    clearTimeout(this.timer);
    this.repeatWhenIdle = this.openCalls > 0;
    this.running = this.options.probe().then(
      () => this.finish(),
      (error: unknown) => {
        if (!this.stopped && !this.repeatWhenIdle) {
          this.options.onDead(error);
        }
        this.finish();
      },
    );
  }

  private finish(): void {
    this.running = undefined;
    if (!this.repeatWhenIdle) {
      this.schedule();
    } else if (this.openCalls === 0) {
      this.check();
    }
  }
}
