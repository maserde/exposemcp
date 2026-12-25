import { randomUUID } from 'node:crypto';
import {
  authenticateSchema,
  CallError,
  CLOSE_CODES,
  createNonce,
  HANDSHAKE_TIMEOUT_MS,
  HUB_IDENTITY,
  type LogEntry,
  MAX_OPEN_CALLS,
  type McpSummary,
  type Progress,
  type PublicKey,
  parseMessage,
  RELAY_PROTOCOL_VERSION,
  type RelayMessage,
  receiveMessage,
  relayMessageSchema,
  sendMessage,
  signProof,
  startHeartbeat,
  type ToolResult,
  verifyProof,
} from '@mcp-platform/shared';
import type { Logger } from 'pino';
import type { WebSocket } from 'ws';
import type { HubIdentity } from '../identity/hub-identity-store.ts';

export interface RelayCall {
  requestId: string;
  relayId: string;
  mcp: string;
  tool: string;
  arguments: Record<string, unknown>;
  signal: AbortSignal;
  onProgress: (progress: Progress) => void;
}

interface OpenCall {
  resolve: (result: ToolResult) => void;
  reject: (error: CallError) => void;
  onProgress: (progress: Progress) => void;
}

interface RelayConnection {
  socket: WebSocket;
  mcps: McpSummary[];
  openCalls: Map<string, OpenCall>;
}

export interface RelayConnectionsOptions {
  /** Read for every connection, because the key can change while the Hub runs. */
  identity: () => HubIdentity;
  findPublicKey: (relayId: string) => Promise<PublicKey | null>;
  /** Called for every new MCP list of a Relay. */
  onMcps?: (relayId: string, mcps: McpSummary[]) => void;
  /** Saves log lines of a Relay, or throws. The Relay sends them again when they were not saved. */
  onLogs?: (relayId: string, entries: LogEntry[]) => void;
  logger: Logger;
  heartbeatIntervalMs?: number;
}

/** The connected Relays, and the calls that are open on them (BE-25, BE-26). */
export class RelayConnections {
  readonly #options: RelayConnectionsOptions;
  readonly #logger: Logger;
  /** Every socket with a claimed Relay ID, also before it is trusted, so `disconnect` can close all of them. */
  readonly #sockets = new Map<WebSocket, string>();
  /** Only Relays that proved their identity and sent their MCP list. */
  readonly #relays = new Map<string, RelayConnection>();

  constructor(options: RelayConnectionsOptions) {
    this.#options = options;
    this.#logger = options.logger;
  }

  /** Checks a new connection and adds it. It never throws: a refused connection is logged and closed. */
  async accept(socket: WebSocket): Promise<void> {
    let relayId: string | undefined;
    socket.on('error', (error) =>
      this.#logger.warn({ event: 'relay_connection_error', relayId, error }, 'The Relay connection had an error'),
    );
    socket.once('close', () => this.#sockets.delete(socket));
    startHeartbeat(socket, this.#options.heartbeatIntervalMs);
    try {
      relayId = await this.#authenticate(socket, (claimedId) => (relayId = claimedId));
    } catch (error) {
      this.#logger.warn({ event: 'relay_refused', relayId, error }, 'Refused a Relay connection');
      socket.close(CLOSE_CODES.refused, 'refused');
    }
  }

  isOnline(relayId: string): boolean {
    return this.#relays.has(relayId);
  }

  mcps(relayId: string): McpSummary[] {
    return this.#relays.get(relayId)?.mcps ?? [];
  }

  /** Closes the connections of a Relay at once, for example after unpairing or a key change. */
  disconnect(relayId: string): void {
    for (const [socket, id] of this.#sockets) {
      if (id === relayId) {
        this.#end(socket, relayId, CLOSE_CODES.unpaired, 'unpaired');
      }
    }
  }

  /** Closes all connections, so every Relay connects again. Used after a change of the Hub key. */
  disconnectAll(): void {
    for (const relayId of new Set(this.#sockets.values())) {
      this.disconnect(relayId);
    }
  }

  close(): void {
    for (const socket of this.#sockets.keys()) {
      socket.terminate();
    }
  }

  callTool({ relayId, requestId, mcp, tool, arguments: args, signal, onProgress }: RelayCall): Promise<ToolResult> {
    const relay = this.#relays.get(relayId);
    if (!relay) {
      return Promise.reject(new CallError('relay_offline', `The Relay ${relayId} is not connected.`));
    }
    if (signal.aborted) {
      return Promise.reject(new CallError('cancelled', 'The client cancelled the call.'));
    }
    if (relay.openCalls.size >= MAX_OPEN_CALLS) {
      return Promise.reject(
        new CallError('too_many_calls', `The Relay ${relayId} already has ${MAX_OPEN_CALLS} open calls.`),
      );
    }
    const id = randomUUID();
    const cancel = () => {
      relay.openCalls.get(id)?.reject(new CallError('cancelled', 'The client cancelled the call.'));
      if (relay.socket.readyState === relay.socket.OPEN) {
        sendMessage(relay.socket, { type: 'cancel', id });
      }
    };
    return new Promise<ToolResult>((resolve, reject) => {
      relay.openCalls.set(id, { resolve, reject, onProgress });
      signal.addEventListener('abort', cancel, { once: true });
      sendMessage(relay.socket, { type: 'call', id, requestId, mcp, tool, arguments: args });
    }).finally(() => {
      relay.openCalls.delete(id);
      signal.removeEventListener('abort', cancel);
    });
  }

  async #authenticate(socket: WebSocket, onClaimedId: (relayId: string) => void): Promise<string> {
    const { identity, findPublicKey } = this.#options;
    const hubNonce = createNonce();
    const answer = receiveMessage(socket, authenticateSchema, HANDSHAKE_TIMEOUT_MS);
    sendMessage(socket, { type: 'challenge', protocolVersion: RELAY_PROTOCOL_VERSION, nonce: hubNonce });
    const { relayId, protocolVersion, nonce: relayNonce, proof } = await answer;
    onClaimedId(relayId);
    this.#sockets.set(socket, relayId);
    if (protocolVersion !== RELAY_PROTOCOL_VERSION) {
      throw new Error(
        `The Relay uses protocol version ${protocolVersion}. This Hub needs version ${RELAY_PROTOCOL_VERSION}.`,
      );
    }
    const publicKey = await findPublicKey(relayId);
    if (!publicKey) {
      throw new Error('The Relay is not paired');
    }
    await verifyProof(proof, publicKey, {
      issuer: relayId,
      audience: HUB_IDENTITY,
      purpose: 'relay_connect',
      hubNonce,
      relayNonce,
    });
    const { keyPair, keyChanges } = identity();
    const hubProof = await signProof(keyPair, {
      issuer: HUB_IDENTITY,
      audience: relayId,
      purpose: 'hub_connect',
      hubNonce,
      relayNonce,
    });
    if (socket.readyState !== socket.OPEN) {
      throw new Error('The connection closed during the identity check');
    }
    this.#listen(socket, relayId);
    sendMessage(socket, { type: 'authenticated', proof: hubProof, keyChanges });
    return relayId;
  }

  #listen(socket: WebSocket, relayId: string): void {
    const relay: RelayConnection = { socket, mcps: [], openCalls: new Map() };
    socket.on('message', (data) => {
      let message: RelayMessage;
      try {
        message = parseMessage(relayMessageSchema, data);
      } catch (error) {
        this.#logger.error(
          { event: 'relay_message_invalid', relayId, error },
          'The Relay sent a message that is not valid',
        );
        return this.#end(socket, relayId, CLOSE_CODES.protocolError, 'invalid message');
      }
      if (message.type === 'mcps') {
        return this.#updateMcps(relayId, relay, message.mcps);
      }
      if (message.type === 'logs') {
        return this.#saveLogs(relayId, socket, message.id, message.entries);
      }
      // A late message of a call that was already cancelled has no open call. This is normal.
      const call = relay.openCalls.get(message.id);
      if (message.type === 'progress') {
        call?.onProgress(message.progress);
      } else if (message.type === 'result') {
        call?.resolve(message.result);
      } else {
        call?.reject(new CallError(message.error.code, message.error.message));
      }
    });
    socket.once('close', (code) => {
      this.#remove(relayId, relay);
      this.#logger.info({ event: 'relay_disconnected', relayId, closeCode: code }, 'The Relay disconnected');
    });
  }

  /** Without the confirmation, the Relay sends the same lines again later. */
  #saveLogs(relayId: string, socket: WebSocket, id: string, entries: LogEntry[]): void {
    try {
      this.#options.onLogs?.(relayId, entries);
      sendMessage(socket, { type: 'logs_saved', id });
    } catch (error) {
      this.#logger.error({ event: 'relay_logs_not_saved', relayId, error }, 'Could not save the logs of a Relay');
    }
  }

  /** The first list also makes the Relay available for calls. */
  #updateMcps(relayId: string, relay: RelayConnection, mcps: McpSummary[]): void {
    if (relay.socket.readyState !== relay.socket.OPEN) {
      return;
    }
    relay.mcps = mcps;
    this.#options.onMcps?.(relayId, mcps);
    const current = this.#relays.get(relayId);
    if (current === relay) {
      return;
    }
    this.#relays.set(relayId, relay);
    if (current) {
      this.#end(current.socket, relayId, CLOSE_CODES.replaced, 'replaced by a new connection', current);
    }
    this.#logger.info({ event: 'relay_connected', relayId, mcps: mcps.map(({ name }) => name) }, 'The Relay connected');
  }

  #end(socket: WebSocket, relayId: string, code: number, reason: string, relay = this.#relays.get(relayId)): void {
    if (relay?.socket === socket) {
      this.#remove(relayId, relay);
    }
    socket.close(code, reason);
  }

  #remove(relayId: string, relay: RelayConnection): void {
    if (this.#relays.get(relayId) === relay) {
      this.#relays.delete(relayId);
    }
    for (const call of relay.openCalls.values()) {
      call.reject(
        new CallError(
          'connection_lost',
          `The connection to the Relay ${relayId} was lost. The tool may already have run.`,
        ),
      );
    }
  }
}
