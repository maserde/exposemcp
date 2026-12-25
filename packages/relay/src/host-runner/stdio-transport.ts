import type { LauncherMessage } from '@mcp-platform/shared';
import { type JSONRPCMessage, parseJSONRPCMessage, type Transport } from '@modelcontextprotocol/client';
import { connectionClosed } from '../mcp/mcp-errors.ts';

type StdioMessage = Exclude<LauncherMessage, { type: 'done' }>;

interface StdioChannel {
  input(line: string): void;
  close(): void;
}

export interface StdioEvents {
  receive(message: StdioMessage): void;
  finish(error?: Error): void;
}

/** Shared SDK transport for a stdio MCP whose process is owned by another service. */
export class StdioTransport implements Transport {
  onclose?: Transport['onclose'];
  onerror?: Transport['onerror'];
  onmessage?: Transport['onmessage'];

  // SDK 2.6 uses these fields to distinguish stdio from HTTP during negotiation.
  readonly stderr = null;
  readonly pid = null;

  readonly #open: (events: StdioEvents) => StdioChannel;
  readonly #onLog: (line: string) => void;
  readonly #failedMessage: (message: string, started: boolean) => string;
  readonly #closed = Promise.withResolvers<void>();
  #channel?: StdioChannel;
  #start?: PromiseWithResolvers<void>;
  #state: 'idle' | 'starting' | 'started' | 'closing' | 'closed' = 'idle';

  constructor(
    open: (events: StdioEvents) => StdioChannel,
    onLog: (line: string) => void,
    failedMessage: (message: string, started: boolean) => string,
  ) {
    this.#open = open;
    this.#onLog = onLog;
    this.#failedMessage = failedMessage;
  }

  /** Opens the channel and waits for confirmation that the process started. */
  async start(): Promise<void> {
    if (this.#state !== 'idle') {
      throw new Error('The MCP transport has already been used.');
    }
    this.#state = 'starting';
    const start = Promise.withResolvers<void>();
    this.#start = start;
    try {
      this.#channel = this.#open({
        receive: (message) => this.#receive(message),
        finish: (error) => this.#finish(error),
      });
    } catch (error) {
      this.#finish(error instanceof Error ? error : connectionClosed('Could not open the MCP transport.', error));
    }
    return start.promise;
  }

  /** Forwards one JSON-RPC message to stdin. */
  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.#channel || this.#state !== 'started') {
      throw connectionClosed('The MCP transport is not open.');
    }
    this.#channel.input(JSON.stringify(message));
  }

  /** Asks the channel to stop the process and waits until it is released. */
  close(): Promise<void> {
    if (this.#state === 'idle') {
      this.#finish();
    } else if (this.#state === 'starting' || this.#state === 'started') {
      this.#state = 'closing';
      this.#start?.reject(connectionClosed('The MCP transport closed before the MCP started.'));
      this.#channel?.close();
    }
    return this.#closed.promise;
  }

  /** Delivers a validated frame to the SDK or the log. */
  #receive(message: StdioMessage): void {
    if (this.#state !== 'starting' && this.#state !== 'started') {
      return;
    }
    switch (message.type) {
      case 'started':
        this.#state = 'started';
        this.#start?.resolve();
        break;
      case 'failed':
        this.#reportError(connectionClosed(this.#failedMessage(message.message, this.#state === 'started')));
        break;
      case 'exited':
        this.#reportError(connectionClosed(`The MCP stopped with exit code ${message.exitCode}.`));
        break;
      case 'log':
        this.#onLog(message.line);
        break;
      case 'output':
        if (this.#state === 'started') {
          this.#output(message.line);
        }
        break;
    }
  }

  /** Routes non-JSON-RPC stdout to the same log filter as stderr. */
  #output(line: string): void {
    let message: JSONRPCMessage;
    try {
      message = parseJSONRPCMessage(JSON.parse(line));
    } catch {
      this.#onLog(line);
      return;
    }
    this.onmessage?.(message);
  }

  /** Reports the failure before the SDK can discard pending requests. */
  #reportError(error: Error): void {
    if (this.#state !== 'starting' && this.#state !== 'started') {
      return;
    }
    const started = this.#state === 'started';
    this.#state = 'closing';
    this.#start?.reject(error);
    if (started) {
      this.onerror?.(error);
    }
  }

  /** Settles closing and notifies the SDK once. */
  #finish(error?: Error): void {
    if (this.#state === 'closed') {
      return;
    }
    try {
      this.#reportError(error ?? connectionClosed('The MCP transport closed.'));
    } finally {
      this.#state = 'closed';
      this.#closed.resolve();
      this.onclose?.();
    }
  }
}
