import type { ManagedRequest } from '@exposemcp/relay/config/managed-mcps.ts';
import { errorStackFrames, mcpErrorForLog } from '@exposemcp/relay/mcp/mcp-error-diagnostics.ts';
import {
  advertiseEncryptionKey,
  authenticatedSchema,
  CallError,
  callErrorCodes,
  challengeSchema,
  createNonce,
  type EncryptionAdvertisement,
  type EncryptionPublicKey,
  followHubKeyChanges,
  HANDSHAKE_TIMEOUT_MS,
  HUB_IDENTITY,
  type HubMessage,
  hubMessageSchema,
  type KeyPair,
  MAX_LOG_TOOL_NAME_CHARS,
  MAX_MESSAGE_BYTES,
  type ManagedResult,
  type ManagementLevel,
  type McpSummary,
  managementLimits,
  manageOperationSchema,
  type Progress,
  type PublicKey,
  parseMessage,
  RELAY_PROTOCOL_VERSION,
  type RelayMessage,
  receiveMessage,
  safeMessageIssues,
  sendMessage,
  signProof,
  startHeartbeat,
  type ToolResult,
  toolCallLogEvents,
  verifyManageProof,
  verifyProof,
} from '@exposemcp/shared';
import type { Logger } from 'pino';
import { WebSocket } from 'ws';
import { hubConnectionLimits, hubConnectionLogEvents } from './hub-connection-constants.ts';
import { hubConnectionErrors } from './hub-connection-errors.ts';

export interface ToolCall {
  requestId: string;
  mcp: string;
  tool: string;
  arguments: Record<string, unknown>;
  signal: AbortSignal;
  /** Forwards progress for the current tool call to its Hub connection. */
  onProgress: (progress: Progress) => void;
}

export interface HubConnectionOptions {
  /** The WebSocket address of the Hub, such as `wss://hub.example.com/api/v1/relay-connection`. */
  url: string;
  relayId: string;
  keyPair: KeyPair;
  hubPublicKey: PublicKey;
  /** Persists a new Hub key after the handshake verifies the signed chain from the trusted key (BE-27). */
  onHubKeyChange: (publicKey: PublicKey) => Promise<void>;
  /** Returns the current MCP inventory for reporting to the Hub. */
  mcps: () => McpSummary[];
  /** Returns the locally configured management level for reporting to the Hub. */
  managementLevel: () => ManagementLevel;
  encryptionPublicKey?: EncryptionPublicKey | undefined;
  /** Runs a tool call against the named MCP and returns its result. */
  callTool: (call: ToolCall) => Promise<ToolResult>;
  /** Runs one verified configuration operation, unless its connection has ended before its turn. */
  manage: (request: ManagedRequest, isConnected: () => boolean) => Promise<ManagedResult>;
  logger: Logger;
  heartbeatIntervalMs?: number;
}

interface ConnectionNonces {
  hubNonce: string;
  relayNonce: string;
}

type ManageMessage = Extract<HubMessage, { type: 'manage' }>;

/** Keeps one connection to the Hub, and runs the calls that arrive on it (BE-25, BE-26). */
export class HubConnection {
  private readonly options: HubConnectionOptions;
  private readonly logger: Logger;
  private closed = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private socket: WebSocket | undefined;
  private ready = false;
  /** Waiting operations of all connections, because operations of an ended one can still wait. */
  private pendingManagement = 0;
  private encryptionAdvertisement: EncryptionAdvertisement | undefined;
  private hubPublicKey: PublicKey;
  private retryMs: number = hubConnectionLimits.firstRetryMs;

  constructor(options: HubConnectionOptions) {
    this.options = options;
    this.hubPublicKey = options.hubPublicKey;
    this.logger = options.logger.child({ relayId: options.relayId });
  }

  /** Opens the Hub connection when none is active or scheduled, and retries after disconnection until closed. */
  start(): void {
    if (this.closed || this.socket || this.retryTimer) {
      return;
    }
    const socket = new WebSocket(this.options.url, {
      maxPayload: MAX_MESSAGE_BYTES,
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
    });
    this.socket = socket;
    startHeartbeat(socket, this.options.heartbeatIntervalMs);
    socket.on('error', (error) =>
      this.logger.warn(
        { event: hubConnectionLogEvents.connectionError.event, error },
        hubConnectionLogEvents.connectionError.message,
      ),
    );
    socket.once('close', (closeCode, reason) => {
      this.socket = undefined;
      this.ready = false;
      if (this.closed) {
        return;
      }
      const delayMs = Math.round(
        this.retryMs *
          (hubConnectionLimits.minRetryDelayFactor + Math.random() / hubConnectionLimits.retryJitterDivisor),
      );
      this.retryMs = Math.min(this.retryMs * hubConnectionLimits.retryBackoffFactor, hubConnectionLimits.maxRetryMs);
      this.logger.warn(
        { event: hubConnectionLogEvents.disconnected.event, closeCode, reason: reason.toString(), delayMs },
        hubConnectionLogEvents.disconnected.message,
      );
      this.retryTimer = setTimeout((): void => {
        this.retryTimer = undefined;
        this.start();
      }, delayMs);
    });
    let reached = false;
    socket.once('open', () => {
      reached = true;
    });
    this.authenticate(socket).catch((error: unknown) => {
      // Without a connection, the real reason is already in `hub_connection_error`.
      if (reached) {
        this.logger.error(
          { event: hubConnectionLogEvents.authenticationFailed.event, error },
          hubConnectionLogEvents.authenticationFailed.message,
        );
      }
      socket.terminate();
    });
  }

  /** Sends the current MCP inventory and management level to the Hub. */
  sendMcps(): void {
    if (this.ready && this.socket) {
      this.send(this.socket, {
        type: 'mcps',
        mcps: this.options.mcps(),
        managementLevel: this.options.managementLevel(),
        encryptionKey: this.encryptionAdvertisement,
      });
    }
  }

  /** Stops Hub reconnection and terminates the current socket, aborting calls tied to it. */
  close(): void {
    this.closed = true;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.socket?.terminate();
  }

  /** Verifies the Hub handshake and persists any trusted Hub key change before reporting MCPs. */
  private async authenticate(socket: WebSocket): Promise<void> {
    const { relayId, keyPair, onHubKeyChange } = this.options;
    const { protocolVersion, nonce: hubNonce } = await receiveMessage(
      socket,
      challengeSchema,
      HANDSHAKE_TIMEOUT_MS * hubConnectionLimits.handshakeReplyWaitFactor,
    );
    if (protocolVersion !== RELAY_PROTOCOL_VERSION) {
      throw hubConnectionErrors.unsupportedProtocolVersion(protocolVersion);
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
    const hubPublicKey = await followHubKeyChanges(this.hubPublicKey, keyChanges);
    await verifyProof(hubProof, hubPublicKey, {
      issuer: HUB_IDENTITY,
      audience: relayId,
      purpose: 'hub_connect',
      hubNonce,
      relayNonce,
    });
    if (hubPublicKey.x !== this.hubPublicKey.x) {
      await onHubKeyChange(hubPublicKey);
      this.hubPublicKey = hubPublicKey;
      this.logger.info({ event: hubConnectionLogEvents.keyChanged.event }, hubConnectionLogEvents.keyChanged.message);
    }
    if (this.socket !== socket || this.closed) {
      return;
    }
    const publicKey = this.options.encryptionPublicKey;
    this.encryptionAdvertisement = publicKey
      ? await advertiseEncryptionKey(keyPair, { relayId, hubNonce, relayNonce }, publicKey)
      : undefined;
    if (this.socket !== socket || this.closed) {
      return;
    }
    this.listen(socket, { hubNonce, relayNonce });
    this.ready = true;
    this.retryMs = hubConnectionLimits.firstRetryMs;
    this.sendMcps();
    this.logger.info({ event: hubConnectionLogEvents.connected.event }, hubConnectionLogEvents.connected.message);
  }

  /** Dispatches Hub calls and cancellations, aborting outstanding calls when the socket closes. */
  private listen(socket: WebSocket, nonces: ConnectionNonces): void {
    const usedManagementIds = new Set<string>();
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
        this.logger.error(
          {
            event: hubConnectionLogEvents.invalidMessage.event,
            error: mcpErrorForLog(error),
            issues: safeMessageIssues(error),
          },
          hubConnectionLogEvents.invalidMessage.message,
        );
        return socket.terminate();
      }
      if (message.type === 'manage') {
        if (this.pendingManagement >= managementLimits.pendingPerRelay) {
          const event = hubConnectionLogEvents.tooManyManagementChanges;
          this.logger.warn({ event: event.event, requestId: message.requestId }, event.message);
          return this.send(socket, {
            type: 'managed',
            id: message.id,
            result: { status: 'refused', code: 'failed' },
          });
        }
        this.pendingManagement++;
        this.runManagement(socket, message, nonces, usedManagementIds)
          .catch((error: unknown) => {
            // Without an answer, the result is unknown to the Hub. A closed connection tells it so (BE-82).
            this.logManagementFailure(message.requestId, error);
            socket.terminate();
          })
          .finally(() => {
            this.pendingManagement--;
          });
        return;
      }
      if (message.type === 'cancel') {
        return running.get(message.id)?.abort();
      }
      const { id, type: _type, ...call } = message;
      const controller = new AbortController();
      running.set(id, controller);
      void this.run(socket, id, { ...call, signal: controller.signal }).finally(() => running.delete(id));
    });
  }

  /** Verifies proof and replay protection before parsing or running an MCP operation. */
  private async runManagement(
    socket: WebSocket,
    message: ManageMessage,
    nonces: ConnectionNonces,
    used: Set<string>,
  ): Promise<void> {
    const { id, requestId, change, proof } = message;
    if (used.has(id)) {
      this.rejectManagement(socket, requestId, 'repeated_id');
      return;
    }
    used.add(id);
    const hubPublicKey = this.hubPublicKey;
    try {
      await verifyManageProof(proof, hubPublicKey, { ...nonces, id, requestId, change, relayId: this.options.relayId });
    } catch (error) {
      this.rejectManagement(socket, requestId, 'invalid_proof', error);
      return;
    }
    if (socket.readyState !== socket.OPEN) {
      return;
    }
    let result: ManagedResult;
    let operation: ReturnType<typeof manageOperationSchema.safeParse> | undefined;
    try {
      operation = manageOperationSchema.safeParse(JSON.parse(change));
    } catch {
      // JSON errors may quote the change, so only log the refusal code.
    }
    if (!operation?.success) {
      const event = hubConnectionLogEvents.invalidManagementChange;
      this.logger.warn({ event: event.event, requestId, code: 'invalid' }, event.message);
      result = { status: 'refused', code: 'invalid' };
    } else {
      try {
        result = await this.options.manage(
          { requestId, operation: operation.data, hubPublicKey },
          () => socket.readyState === socket.OPEN,
        );
      } catch (error) {
        this.logManagementFailure(requestId, error);
        result = { status: 'refused', code: 'failed' };
      }
    }
    this.send(socket, { type: 'managed', id, result });
  }

  /** Logs the cause of an unexpected failure without the content of the operation. */
  private logManagementFailure(requestId: string, error: unknown): void {
    const event = hubConnectionLogEvents.managementFailed;
    this.logger.error({ event: event.event, requestId, error: mcpErrorForLog(error) }, event.message);
  }

  /** Terminates a connection that sent a replay or invalid management proof. */
  private rejectManagement(
    socket: WebSocket,
    requestId: string,
    code: 'repeated_id' | 'invalid_proof',
    error?: unknown,
  ): void {
    const event = hubConnectionLogEvents.managementProofRejected;
    this.logger.error({ event: event.event, requestId, code, error: mcpErrorForLog(error) }, event.message);
    socket.terminate();
  }

  /** Runs one tool call and sends its result or platform error to the Hub. */
  private async run(socket: WebSocket, id: string, call: Omit<ToolCall, 'onProgress'>): Promise<void> {
    const started = performance.now();
    const log = { requestId: call.requestId, mcp: call.mcp, tool: call.tool.slice(0, MAX_LOG_TOOL_NAME_CHARS) };
    this.logger.info({ event: toolCallLogEvents.started.event, ...log }, toolCallLogEvents.started.message);
    try {
      const result = await this.options.callTool({
        ...call,
        onProgress: (progress: Progress): void => this.send(socket, { type: 'progress', id, progress }),
      });
      this.send(socket, { type: 'result', id, result });
      this.logger.info(
        {
          event: toolCallLogEvents.finished.event,
          ...log,
          failed: result.isError ?? false,
          durationMs: duration(started),
        },
        toolCallLogEvents.finished.message,
      );
    } catch (error) {
      const isCallError = error instanceof CallError;
      const { code, message } = isCallError ? error : hubConnectionErrors.unexpectedCallFailure();
      const diagnostic = mcpErrorForLog(isCallError ? error.cause : error);
      const stack = isCallError ? undefined : errorStackFrames(error);
      this.logger[code === callErrorCodes.cancelled ? 'info' : 'error'](
        {
          event: toolCallLogEvents.failed.event,
          ...log,
          code,
          error: {
            message: message.replaceAll(call.tool, () => log.tool),
            diagnostic,
            stack: stack?.replaceAll(call.tool, () => log.tool),
          },
          durationMs: duration(started),
        },
        toolCallLogEvents.failed.message,
      );
      this.send(socket, { type: 'error', id, error: { code, message } });
    }
  }

  /** Sends a Relay message only while the socket is still open. */
  private send(socket: WebSocket, message: RelayMessage): void {
    if (socket.readyState === socket.OPEN) {
      sendMessage(socket, message);
    }
  }
}

/** Returns the elapsed call time rounded to milliseconds. */
function duration(started: number): number {
  return Math.round(performance.now() - started);
}
