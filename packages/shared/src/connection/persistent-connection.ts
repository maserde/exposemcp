import type { Logger } from 'pino';
import { WebSocket } from 'ws';
import { MAX_MESSAGE_BYTES } from '../protocol.ts';
import { HANDSHAKE_TIMEOUT_MS } from './handshake.ts';
import { startHeartbeat } from './socket.ts';

const FIRST_RETRY_MS = 500;

export interface PersistentConnectionOptions {
  url: string;
  /** The other side, for the logs. The events start with this name, such as `hub_connected`. */
  peer: 'hub' | 'relay';
  /** Checks the other side and adds the message listeners. The connection is ready when it resolves. */
  authenticate: (socket: WebSocket) => Promise<void>;
  onReady?: (socket: WebSocket) => void;
  logger: Logger;
  maxRetryMs?: number;
  heartbeatIntervalMs?: number;
}

/** Keeps one connection to a server, and connects again after every loss (BE-25). */
export class PersistentConnection {
  readonly #options: PersistentConnectionOptions;
  readonly #stop = new AbortController();
  readonly #name: string;
  #socket: WebSocket | undefined;
  #ready = false;
  #retryMs = FIRST_RETRY_MS;

  constructor(options: PersistentConnectionOptions) {
    this.#options = options;
    this.#name = options.peer === 'hub' ? 'Hub' : 'Relay';
  }

  /** The current connection, only while both sides trust it. */
  get socket(): WebSocket | undefined {
    return this.#ready ? this.#socket : undefined;
  }

  start(): void {
    if (this.#stop.signal.aborted) {
      return;
    }
    const { url, peer, logger, heartbeatIntervalMs, maxRetryMs = 30_000 } = this.#options;
    const socket = new WebSocket(url, { maxPayload: MAX_MESSAGE_BYTES, handshakeTimeout: HANDSHAKE_TIMEOUT_MS });
    this.#socket = socket;
    startHeartbeat(socket, heartbeatIntervalMs);
    socket.on('error', (error) =>
      logger.warn({ event: `${peer}_connection_error`, error }, `The ${this.#name} connection had an error`),
    );
    socket.once('close', (closeCode, reason) => {
      this.#ready = false;
      if (this.#stop.signal.aborted) {
        return;
      }
      const delayMs = Math.round(this.#retryMs * (0.5 + Math.random() / 2));
      this.#retryMs = Math.min(this.#retryMs * 2, maxRetryMs);
      logger.warn(
        { event: `${peer}_disconnected`, closeCode, reason: reason.toString(), delayMs },
        `The ${this.#name} connection closed. Trying again`,
      );
      const timer = setTimeout(() => this.start(), delayMs);
      this.#stop.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    });
    let reached = false;
    socket.once('open', () => {
      reached = true;
    });
    this.#connect(socket).catch((error: unknown) => {
      // Without a connection, the real reason is already in the connection error.
      if (reached) {
        logger.error(
          { event: `${peer}_authentication_failed`, error },
          `Could not connect to the ${this.#name} safely`,
        );
      }
      socket.terminate();
    });
  }

  close(): void {
    this.#stop.abort();
    this.#socket?.terminate();
  }

  async #connect(socket: WebSocket): Promise<void> {
    const { authenticate, onReady, peer, logger } = this.#options;
    await authenticate(socket);
    this.#ready = true;
    this.#retryMs = FIRST_RETRY_MS;
    onReady?.(socket);
    logger.info({ event: `${peer}_connected` }, `Connected to the ${this.#name}`);
  }
}
