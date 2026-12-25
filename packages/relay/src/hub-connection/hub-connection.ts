import { randomUUID } from 'node:crypto';
import {
  authenticatedSchema,
  CallError,
  challengeSchema,
  createNonce,
  followHubKeyChanges,
  HANDSHAKE_TIMEOUT_MS,
  HUB_IDENTITY,
  type HubMessage,
  hubMessageSchema,
  type KeyPair,
  type LogEntry,
  MAX_MESSAGE_BYTES,
  type McpSummary,
  type Progress,
  type PublicKey,
  parseMessage,
  RELAY_PROTOCOL_VERSION,
  type RelayMessage,
  receiveMessage,
  sendMessage,
  signProof,
  startHeartbeat,
  type ToolResult,
  verifyProof,
} from '@mcp-platform/shared';
import type { Logger } from 'pino';
import { WebSocket } from 'ws';

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;
const LOG_CONFIRMATION_MS = 30_000;

export interface ToolCall {
  requestId: string;
  mcp: string;
  tool: string;
  arguments: Record<string, unknown>;
  signal: AbortSignal;
  onProgress: (progress: Progress) => void;
}

export interface HubConnectionOptions {
  /** The WebSocket address of the Hub, such as `wss://hub.example.com/api/v1/relay-connection`. */
  url: string;
  relayId: string;
  keyPair: KeyPair;
  hubPublicKey: PublicKey;
  /** Saves a new Hub key that was signed with the old one (BE-27). */
  onHubKeyChange: (publicKey: PublicKey) => Promise<void>;
  mcps: () => McpSummary[];
  callTool: (call: ToolCall) => Promise<ToolResult>;
  onConnected?: () => void;
  logger: Logger;
  heartbeatIntervalMs?: number;
}

/** Keeps one connection to the Hub, and runs the calls that arrive on it (BE-25, BE-26). */
export class HubConnection {
  readonly #options: HubConnectionOptions;
  readonly #logger: Logger;
  readonly #stop = new AbortController();
  #socket: WebSocket | undefined;
  #ready = false;
  #hubPublicKey: PublicKey;
  #retryMs = FIRST_RETRY_MS;
  /** The log lines that wait for the confirmation of the Hub. There is never more than one batch. */
  #logBatch: { id: string; confirm: () => void } | undefined;

  constructor(options: HubConnectionOptions) {
    this.#options = options;
    this.#hubPublicKey = options.hubPublicKey;
    this.#logger = options.logger.child({ relayId: options.relayId });
  }

  start(): void {
    if (this.#stop.signal.aborted) {
      return;
    }
    const socket = new WebSocket(this.#options.url, {
      maxPayload: MAX_MESSAGE_BYTES,
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
    });
    this.#socket = socket;
    startHeartbeat(socket, this.#options.heartbeatIntervalMs);
    socket.on('error', (error) =>
      this.#logger.warn({ event: 'hub_connection_error', error }, 'The Hub connection had an error'),
    );
    socket.once('close', (closeCode, reason) => {
      this.#ready = false;
      if (this.#stop.signal.aborted) {
        return;
      }
      const delayMs = Math.round(this.#retryMs * (0.5 + Math.random() / 2));
      this.#retryMs = Math.min(this.#retryMs * 2, MAX_RETRY_MS);
      this.#logger.warn(
        { event: 'hub_disconnected', closeCode, reason: reason.toString(), delayMs },
        'The Hub connection closed. Trying again',
      );
      const timer = setTimeout(() => this.start(), delayMs);
      this.#stop.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    });
    this.#authenticate(socket).catch((error: unknown) => {
      this.#logger.error({ event: 'hub_authentication_failed', error }, 'Could not connect to the Hub safely');
      socket.terminate();
    });
  }

  /** Sends the current MCP list. Call this when an MCP or its tools changed. */
  sendMcps(): void {
    if (this.#ready && this.#socket) {
      this.#send(this.#socket, { type: 'mcps', mcps: this.#options.mcps() });
    }
  }

  /** Resolves when the Hub saved the lines. Nothing is logged here, because this would create new lines without end. */
  async sendLogs(entries: LogEntry[]): Promise<void> {
    const socket = this.#socket;
    if (!this.#ready || !socket) {
      throw new Error('The Hub is not connected.');
    }
    const id = randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const onClose = () => reject(new Error('The connection to the Hub closed before it saved the logs.'));
    const timer = setTimeout(() => reject(new Error('The Hub did not confirm the logs in time.')), LOG_CONFIRMATION_MS);
    socket.once('close', onClose);
    this.#logBatch = { id, confirm: resolve };
    this.#send(socket, { type: 'logs', id, entries: entries as never });
    try {
      await promise;
    } finally {
      clearTimeout(timer);
      socket.off('close', onClose);
      this.#logBatch = undefined;
    }
  }

  close(): void {
    this.#stop.abort();
    this.#socket?.terminate();
  }

  async #authenticate(socket: WebSocket): Promise<void> {
    const { relayId, keyPair, onHubKeyChange } = this.#options;
    const { protocolVersion, nonce: hubNonce } = await receiveMessage(
      socket,
      challengeSchema,
      HANDSHAKE_TIMEOUT_MS * 2,
    );
    if (protocolVersion !== RELAY_PROTOCOL_VERSION) {
      throw new Error(
        `The Hub uses protocol version ${protocolVersion}. This Relay needs version ${RELAY_PROTOCOL_VERSION}.`,
      );
    }
    const relayNonce = createNonce();
    const proof = await signProof(keyPair, {
      issuer: relayId,
      audience: HUB_IDENTITY,
      purpose: 'relay_connect',
      hubNonce,
      relayNonce,
    });
    const answer = receiveMessage(socket, authenticatedSchema, HANDSHAKE_TIMEOUT_MS);
    sendMessage(socket, {
      type: 'authenticate',
      protocolVersion: RELAY_PROTOCOL_VERSION,
      relayId,
      nonce: relayNonce,
      proof,
    });
    const { proof: hubProof, keyChanges } = await answer;
    const hubPublicKey = await followHubKeyChanges(this.#hubPublicKey, keyChanges);
    await verifyProof(hubProof, hubPublicKey, {
      issuer: HUB_IDENTITY,
      audience: relayId,
      purpose: 'hub_connect',
      hubNonce,
      relayNonce,
    });
    if (hubPublicKey.x !== this.#hubPublicKey.x) {
      await onHubKeyChange(hubPublicKey);
      this.#hubPublicKey = hubPublicKey;
      this.#logger.info({ event: 'hub_key_changed' }, 'The Hub has a new key, signed with the old one');
    }
    this.#listen(socket);
    this.#ready = true;
    this.#retryMs = FIRST_RETRY_MS;
    this.sendMcps();
    this.#logger.info({ event: 'hub_connected' }, 'Connected to the Hub');
    this.#options.onConnected?.();
  }

  #listen(socket: WebSocket): void {
    const running = new Map<string, AbortController>();
    socket.once('close', () => {
      for (const controller of running.values()) {
        controller.abort();
      }
    });
    socket.on('message', (data) => {
      let message: HubMessage;
      try {
        message = parseMessage(hubMessageSchema, data);
      } catch (error) {
        this.#logger.error({ event: 'hub_message_invalid', error }, 'The Hub sent a message that is not valid');
        return socket.terminate();
      }
      if (message.type === 'cancel') {
        return running.get(message.id)?.abort();
      }
      if (message.type === 'logs_saved') {
        if (message.id === this.#logBatch?.id) {
          this.#logBatch.confirm();
        }
        return;
      }
      const { id, type: _type, ...call } = message;
      const controller = new AbortController();
      running.set(id, controller);
      void this.#run(socket, id, { ...call, signal: controller.signal }).finally(() => running.delete(id));
    });
  }

  async #run(socket: WebSocket, id: string, call: Omit<ToolCall, 'onProgress'>): Promise<void> {
    const started = performance.now();
    const log = { requestId: call.requestId, mcp: call.mcp, tool: call.tool };
    this.#logger.info({ event: 'tool_call_started', ...log }, 'Started a tool call');
    try {
      const result = await this.#options.callTool({
        ...call,
        onProgress: (progress) => this.#send(socket, { type: 'progress', id, progress }),
      });
      this.#send(socket, { type: 'result', id, result });
      this.#logger.info(
        { event: 'tool_call_finished', ...log, failed: result.isError ?? false, durationMs: duration(started) },
        'Finished a tool call',
      );
    } catch (error) {
      const { code, message } =
        error instanceof CallError ? error : new CallError('internal_error', 'The Relay could not run the call.');
      this.#logger[code === 'cancelled' ? 'info' : 'error'](
        { event: 'tool_call_failed', ...log, code, error, durationMs: duration(started) },
        'A tool call failed',
      );
      this.#send(socket, { type: 'error', id, error: { code, message } });
    }
  }

  #send(socket: WebSocket, message: RelayMessage): void {
    if (socket.readyState === socket.OPEN) {
      sendMessage(socket, message);
    }
  }
}

function duration(started: number): number {
  return Math.round(performance.now() - started);
}
