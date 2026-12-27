import { randomUUID } from 'node:crypto';
import type { HubIdentity } from '@exposemcp/hub/identity/hub-identity-store.ts';
import {
  authenticateSchema,
  type CallError,
  CLOSE_CODES,
  createNonce,
  HANDSHAKE_TIMEOUT_MS,
  HUB_IDENTITY,
  MAX_HUB_KEY_CHANGES,
  MAX_OPEN_CALLS,
  type ManagementLevel,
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
} from '@exposemcp/shared';
import type { Logger } from 'pino';
import type { WebSocket } from 'ws';
import { relayCloseReasons, relaysLogEvents } from './relays-constants.ts';
import { relayErrors } from './relays-errors.ts';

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
  managementLevel: ManagementLevel | null;
  openCalls: Map<string, OpenCall>;
}

export interface RelayConnectionsOptions {
  /** Read for every connection, because the key can change while the Hub runs. */
  identity: () => HubIdentity;
  /** Returns the paired Relay's saved public key, or null when no key is available. */
  findPublicKey: (relayId: string) => Promise<PublicKey | null>;
  /** Called for every new MCP list of a Relay. */
  onMcps?: (relayId: string, mcps: McpSummary[]) => void;
  logger: Logger;
  heartbeatIntervalMs?: number;
}

/** The connected Relays, and the calls that are open on them (BE-25, BE-26). */
export class RelayConnections {
  private readonly options: RelayConnectionsOptions;
  private readonly logger: Logger;
  /** Every socket with a claimed Relay ID, also before it is trusted, so `disconnect` can close all of them. */
  private readonly sockets = new Map<WebSocket, string>();
  /** Only Relays that proved their identity and sent their MCP list. */
  private readonly relays = new Map<string, RelayConnection>();

  constructor(options: RelayConnectionsOptions) {
    this.options = options;
    this.logger = options.logger;
  }

  /** Checks a new connection and adds it. It never throws: a refused connection is logged and closed. */
  async accept(socket: WebSocket): Promise<void> {
    let relayId: string | undefined;
    socket.on('error', (error) =>
      this.logger.warn(
        { event: relaysLogEvents.relayConnectionError.event, relayId, error },
        relaysLogEvents.relayConnectionError.message,
      ),
    );
    socket.once('close', () => this.sockets.delete(socket));
    startHeartbeat(socket, this.options.heartbeatIntervalMs);
    try {
      relayId = await this.authenticate(socket, (claimedId) => (relayId = claimedId));
    } catch (error) {
      this.logger.warn(
        { event: relaysLogEvents.relayRefused.event, relayId, error },
        relaysLogEvents.relayRefused.message,
      );
      if (socket.readyState < socket.CLOSING) {
        socket.close(CLOSE_CODES.refused, 'refused');
      }
    }
  }

  /** Checks whether the Hub has registered the Relay as available for calls. */
  isOnline(relayId: string): boolean {
    return this.relays.has(relayId);
  }

  /** Returns the Relay's latest MCP inventory, or an empty list when it is not online. */
  mcps(relayId: string): McpSummary[] {
    return this.relays.get(relayId)?.mcps ?? [];
  }

  /** Returns the latest reported management level, or null if unknown or offline. */
  managementLevel(relayId: string): ManagementLevel | null {
    return this.relays.get(relayId)?.managementLevel ?? null;
  }

  /** Closes the connections of a Relay at once, for example after unpairing or a key change. */
  disconnect(relayId: string): void {
    for (const [socket, id] of this.sockets) {
      if (id === relayId) {
        this.end(socket, relayId, CLOSE_CODES.unpaired, relayCloseReasons.unpaired);
      }
    }
  }

  /** Closes all connections, so every Relay connects again. Used after a change of the Hub key. */
  disconnectAll(): void {
    for (const [socket, relayId] of this.sockets) {
      this.end(socket, relayId, CLOSE_CODES.unpaired, relayCloseReasons.unpaired);
    }
  }

  /** Terminates every tracked Relay socket, including connections still authenticating. */
  close(): void {
    for (const socket of this.sockets.keys()) {
      socket.terminate();
    }
  }

  /** Sends a tool call to an online Relay and tracks its result, progress, and cancellation. */
  callTool({ relayId, requestId, mcp, tool, arguments: args, signal, onProgress }: RelayCall): Promise<ToolResult> {
    const relay: RelayConnection | undefined = this.relays.get(relayId);
    if (!relay) {
      return Promise.reject(relayErrors.offline(relayId));
    }
    if (signal.aborted) {
      return Promise.reject(relayErrors.clientCancelled());
    }
    if (relay.openCalls.size >= MAX_OPEN_CALLS) {
      return Promise.reject(relayErrors.tooManyOpenCalls(relayId));
    }
    const id = randomUUID();
    /** Rejects the pending tool call and forwards cancellation if the Relay socket is still open. */
    const cancel = (): void => {
      relay.openCalls.get(id)?.reject(relayErrors.clientCancelled());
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

  /** Authenticates a paired Relay and sends the Hub's proof and recent key changes. */
  private async authenticate(socket: WebSocket, onClaimedId: (relayId: string) => void): Promise<string> {
    const { identity, findPublicKey } = this.options;
    const hubNonce = createNonce();
    const answer = receiveMessage(socket, authenticateSchema, HANDSHAKE_TIMEOUT_MS);
    sendMessage(socket, { type: 'challenge', protocolVersion: RELAY_PROTOCOL_VERSION, nonce: hubNonce });
    const { relayId, protocolVersion, nonce: relayNonce, proof } = await answer;
    onClaimedId(relayId);
    this.sockets.set(socket, relayId);
    if (protocolVersion !== RELAY_PROTOCOL_VERSION) {
      throw relayErrors.unsupportedProtocolVersion(protocolVersion);
    }
    const publicKey = await findPublicKey(relayId);
    if (!publicKey) {
      throw relayErrors.relayNotPaired();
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
      throw relayErrors.closedDuringIdentityCheck();
    }
    this.listen(socket, relayId);
    sendMessage(socket, {
      type: 'authenticated',
      proof: hubProof,
      keyChanges: keyChanges.slice(-MAX_HUB_KEY_CHANGES),
    });
    return relayId;
  }

  /** Accepts inventory updates and routes tool messages to pending calls, closing the socket on protocol errors. */
  private listen(socket: WebSocket, relayId: string): void {
    const relay: RelayConnection = { socket, mcps: [], managementLevel: null, openCalls: new Map() };
    socket.on('message', (data) => {
      let message: RelayMessage;
      try {
        message = parseMessage(relayMessageSchema, data);
      } catch (error) {
        this.logger.error(
          { event: relaysLogEvents.relayMessageInvalid.event, relayId, error },
          relaysLogEvents.relayMessageInvalid.message,
        );
        return this.end(socket, relayId, CLOSE_CODES.protocolError, relayCloseReasons.invalidMessage);
      }
      if (message.type === 'mcps') {
        return this.updateMcps(relayId, relay, message.mcps, message.managementLevel ?? null);
      }
      // A late message of a call that was already cancelled has no open call. This is normal.
      const call = relay.openCalls.get(message.id);
      if (message.type === 'progress') {
        call?.onProgress(message.progress);
      } else if (message.type === 'result') {
        call?.resolve(message.result);
      } else if (message.type === 'error') {
        call?.reject(relayErrors.reportedCallFailure(message.error.code, message.error.message));
      }
    });
    socket.once('close', (code) => {
      this.remove(relayId, relay);
      this.logger.info(
        { event: relaysLogEvents.relayDisconnected.event, relayId, closeCode: code },
        relaysLogEvents.relayDisconnected.message,
      );
    });
  }

  /** Replaces the inventory and reported level, making the Relay available when its first list arrives. */
  private updateMcps(
    relayId: string,
    relay: RelayConnection,
    mcps: McpSummary[],
    managementLevel: ManagementLevel | null,
  ): void {
    if (relay.socket.readyState !== relay.socket.OPEN) {
      return;
    }
    const previousLevel = relay.managementLevel;
    relay.mcps = mcps;
    relay.managementLevel = managementLevel;
    this.options.onMcps?.(relayId, mcps);
    const current = this.relays.get(relayId);
    if (current === relay) {
      if (previousLevel !== managementLevel) {
        this.logger.info(
          { event: relaysLogEvents.relayManagementLevelChanged.event, relayId, managementLevel },
          relaysLogEvents.relayManagementLevelChanged.message,
        );
      }
      return;
    }
    this.relays.set(relayId, relay);
    if (current) {
      this.end(current.socket, relayId, CLOSE_CODES.replaced, relayCloseReasons.replaced, current);
    }
    this.logger.info(
      { event: relaysLogEvents.relayConnected.event, relayId, managementLevel, mcps: mcps.map(({ name }) => name) },
      relaysLogEvents.relayConnected.message,
    );
  }

  /** Closes the socket without removing a replacement connection for the same Relay. */
  private end(
    socket: WebSocket,
    relayId: string,
    code: number,
    reason: string,
    relay: RelayConnection | undefined = this.relays.get(relayId),
  ): void {
    if (relay?.socket === socket) {
      this.remove(relayId, relay);
    }
    socket.close(code, reason);
  }

  /** Rejects the connection's pending calls and clears the active Relay only if it still owns that entry. */
  private remove(relayId: string, relay: RelayConnection): void {
    if (this.relays.get(relayId) === relay) {
      this.relays.delete(relayId);
    }
    for (const call of relay.openCalls.values()) {
      call.reject(relayErrors.connectionLost(relayId));
    }
  }
}
