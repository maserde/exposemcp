export interface HealthCheckOptions {
  /** Sends one small request to the MCP. */
  probe: () => Promise<unknown>;
  onDead: (error: unknown) => void;
  intervalMs: number;
}

/**
 * Checks from time to time if an MCP still answers.
 * A busy MCP can be too slow to answer, so a check never ends the session while a tool call is open.
 */
export class HealthCheck {
  readonly #options: HealthCheckOptions;
  #openCalls = 0;
  /** A call was open during the last check, so its result decides nothing. */
  #repeatWhenIdle = false;
  #running: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(options: HealthCheckOptions) {
    this.#options = options;
  }

  schedule(): void {
    if (this.#stopped) {
      return;
    }
    this.#timer = setTimeout(() => {
      if (this.#openCalls > 0) {
        this.#repeatWhenIdle = true;
      } else {
        this.#check();
      }
    }, this.#options.intervalMs);
  }

  callStarted(): void {
    this.#openCalls += 1;
    if (this.#running) {
      this.#repeatWhenIdle = true;
    }
  }

  callEnded({ connectionFailed }: { connectionFailed: boolean }): void {
    this.#openCalls -= 1;
    if (connectionFailed || (this.#openCalls === 0 && this.#repeatWhenIdle)) {
      this.#check();
    }
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    await this.#running;
  }

  #check(): void {
    if (this.#stopped || this.#running) {
      return;
    }
    clearTimeout(this.#timer);
    this.#repeatWhenIdle = this.#openCalls > 0;
    this.#running = this.#options.probe().then(
      () => this.#finish(),
      (error: unknown) => {
        if (!this.#stopped && !this.#repeatWhenIdle) {
          this.#options.onDead(error);
        }
        this.#finish();
      },
    );
  }

  #finish(): void {
    this.#running = undefined;
    if (!this.#repeatWhenIdle) {
      this.schedule();
    } else if (this.#openCalls === 0) {
      this.#check();
    }
  }
}
