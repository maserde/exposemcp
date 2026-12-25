import {
  authenticateToServer,
  CallError,
  followHubKeyChanges,
  HUB_LINK,
  type HubMessage,
  hubMessageSchema,
  type KeyPair,
  type McpSummary,
  PersistentConnection,
  type Progress,
  type PublicKey,
  parseMessage,
  type RelayMessage,
  sendMessage,
  type ToolResult,
} from '@mcp-platform/shared';
import type { Logger } from 'pino';
import type { WebSocket } from 'ws';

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
  logger: Logger;
  heartbeatIntervalMs?: number;
}

/** Keeps one connection to the Hub, and runs the calls that arrive on it (BE-25, BE-26). */
export class HubConnection {
  readonly #options: HubConnectionOptions;
  readonly #logger: Logger;
  readonly #connection: PersistentConnection;
  #hubPublicKey: PublicKey;

  constructor(options: HubConnectionOptions) {
    const { url, relayId, hubPublicKey, heartbeatIntervalMs } = options;
    this.#options = options;
    this.#hubPublicKey = hubPublicKey;
    this.#logger = options.logger.child({ relayId });
    this.#connection = new PersistentConnection({
      url,
      peer: 'hub',
      authenticate: (socket) => this.#authenticate(socket),
      onReady: () => this.sendMcps(),
      logger: this.#logger,
      heartbeatIntervalMs,
    });
  }

  start(): void {
    this.#connection.start();
  }

  /** Sends the current MCP list. Call this when an MCP or its tools changed. */
  sendMcps(): void {
    const { socket } = this.#connection;
    if (socket) {
      this.#send(socket, { type: 'mcps', mcps: this.#options.mcps() });
    }
  }

  close(): void {
    this.#connection.close();
  }

  async #authenticate(socket: WebSocket): Promise<void> {
    const { relayId, keyPair, onHubKeyChange } = this.#options;
    const hubPublicKey = await authenticateToServer(socket, HUB_LINK, {
      id: relayId,
      keyPair,
      serverKey: (keyChanges) => followHubKeyChanges(this.#hubPublicKey, keyChanges),
    });
    if (hubPublicKey.x !== this.#hubPublicKey.x) {
      await onHubKeyChange(hubPublicKey);
      this.#hubPublicKey = hubPublicKey;
      this.#logger.info({ event: 'hub_key_changed' }, 'The Hub has a new key, signed with the old one');
    }
    this.#listen(socket);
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
