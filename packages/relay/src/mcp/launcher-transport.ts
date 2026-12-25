import {
  LAUNCHER_PATH,
  type Launch,
  launcherMessageSchema,
  launcherRequestSchema,
  MAX_MESSAGE_BYTES,
  parseMessage,
  sendMessage,
} from '@mcp-platform/shared';
import { type JSONRPCMessage, parseJSONRPCMessage, type Transport } from '@modelcontextprotocol/client';
import { type RawData, WebSocket } from 'ws';
import { connectionClosed } from './mcp-errors.ts';

export interface LauncherTransportOptions {
  socketPath: string;
  launch: Launch;
  onLog: (line: string) => void;
}

/** A stdio MCP whose process and pipes are owned by the Launcher. */
export class LauncherTransport implements Transport {
  onclose?: Transport['onclose'];
  onerror?: Transport['onerror'];
  onmessage?: Transport['onmessage'];

  // SDK 2.6 uses these fields to distinguish stdio from HTTP during negotiation.
  readonly stderr = null;
  readonly pid = null;

  readonly #options: LauncherTransportOptions;
  readonly #closed = Promise.withResolvers<void>();
  #socket?: WebSocket;
  #start?: PromiseWithResolvers<void>;
  #state: 'idle' | 'starting' | 'started' | 'closing' | 'closed' = 'idle';

  constructor(options: LauncherTransportOptions) {
    this.#options = options;
  }

  /** Opens the socket and waits for the Launcher to confirm startup. */
  async start(): Promise<void> {
    if (this.#state !== 'idle') {
      throw new Error('The Launcher transport has already been used.');
    }
    const { socketPath, launch } = this.#options;
    const validated = launcherRequestSchema.safeParse({ type: 'start', launch });
    if (!validated.success) {
      throw new Error('The MCP launch settings are invalid.', { cause: validated.error });
    }
    const socket = new WebSocket(`ws+unix://${socketPath}:${LAUNCHER_PATH}`, { maxPayload: MAX_MESSAGE_BYTES });
    this.#socket = socket;
    this.#state = 'starting';
    const start = Promise.withResolvers<void>();
    this.#start = start;
    socket.once('open', () => {
      try {
        sendMessage(socket, validated.data);
      } catch (cause) {
        this.#fail(connectionClosed('Could not send the start request to the Launcher.', cause));
      }
    });
    socket.on('message', (data) => this.#receive(data));
    socket.on('error', (cause: NodeJS.ErrnoException) => {
      const missing = this.#state === 'starting' && (cause.code === 'ENOENT' || cause.code === 'ECONNREFUSED');
      this.#fail(connectionClosed(missing ? 'The Launcher is not running.' : 'The Launcher connection failed.', cause));
    });
    socket.once('close', (code) => {
      try {
        this.#fail(connectionClosed(`The Launcher connection closed with code ${code}.`));
      } finally {
        this.#finishClose();
      }
    });
    return start.promise;
  }

  /** Forwards one JSON-RPC message to stdin. */
  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.#socket || this.#state !== 'started' || this.#socket.readyState !== WebSocket.OPEN) {
      throw connectionClosed('The Launcher connection is not open.');
    }
    sendMessage(this.#socket, { type: 'input', line: JSON.stringify(message) });
  }

  /** Closing the socket asks the Launcher to stop the MCP. */
  close(): Promise<void> {
    if (this.#state === 'idle') {
      this.#finishClose();
    } else if (this.#state === 'starting' || this.#state === 'started') {
      this.#state = 'closing';
      this.#start?.reject(connectionClosed('The Launcher connection closed before the MCP started.'));
      this.#socket?.close();
    }
    return this.#closed.promise;
  }

  /** Dispatches a validated Launcher frame without treating stdout noise as a transport failure. */
  #receive(data: RawData): void {
    if (this.#state !== 'starting' && this.#state !== 'started') {
      return;
    }
    let message: ReturnType<typeof launcherMessageSchema.parse>;
    try {
      message = parseMessage(launcherMessageSchema, data);
    } catch (cause) {
      this.#fail(connectionClosed('The Launcher sent an invalid message.', cause));
      return;
    }
    switch (message.type) {
      case 'started':
        this.#state = 'started';
        this.#start?.resolve();
        break;
      case 'failed':
        this.#fail(
          connectionClosed(
            `The Launcher ${this.#state === 'started' ? 'stopped' : 'could not start'} the MCP: ${message.message}`,
          ),
        );
        break;
      case 'exited':
        this.#fail(connectionClosed(`The MCP stopped with exit code ${message.exitCode}.`));
        break;
      case 'log':
        this.#options.onLog(message.line);
        break;
      case 'output':
        if (this.#state === 'started') {
          this.#output(message.line);
        }
        break;
      case 'done':
        this.#fail(connectionClosed('The Launcher returned a response for a different operation.'));
        break;
    }
  }

  /** Lets the SDK parse JSON-RPC and routes other stdout to the log. */
  #output(line: string): void {
    let message: JSONRPCMessage;
    try {
      message = parseJSONRPCMessage(JSON.parse(line));
    } catch {
      this.#options.onLog(line);
      return;
    }
    this.onmessage?.(message);
  }

  /** Reports a terminal reason before the SDK tears down pending requests. */
  #fail(error: Error): void {
    if (this.#state !== 'starting' && this.#state !== 'started') {
      return;
    }
    const started = this.#state === 'started';
    this.#state = 'closing';
    this.#start?.reject(error);
    try {
      if (started) {
        this.onerror?.(error);
      }
    } finally {
      this.#socket?.terminate();
    }
  }

  /** Settles the close promise and notifies the SDK once. */
  #finishClose(): void {
    this.#state = 'closed';
    this.#closed.resolve();
    this.onclose?.();
  }
}
