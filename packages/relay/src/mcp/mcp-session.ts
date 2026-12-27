import { isDeepStrictEqual } from 'node:util';
import type { McpEntry } from '@exposemcp/relay/config/parse-mcp-config.ts';
import {
  type Progress,
  progressSchema,
  type Tool,
  type ToolResult,
  toolResultSchema,
  toolSchema,
} from '@exposemcp/shared';
import {
  type CallToolResult,
  Client,
  SdkHttpError,
  SseError,
  type Tool as ToolDefinition,
} from '@modelcontextprotocol/client';
import { createTransport } from './create-transport.ts';
import { HealthCheck } from './health-check.ts';
import { mcpLimits } from './mcp-constants.ts';
import { isConnectionError } from './mcp-error-diagnostics.ts';
import { mcpErrors } from './mcp-errors.ts';

export interface ToolCallOptions {
  signal: AbortSignal;
  /** Receives validated progress from a tool call while it is not cancelled. */
  onProgress: (progress: Progress) => void;
}

export interface McpSessionOptions {
  healthCheckIntervalMs: number;
  healthCheckTimeoutMs: number;
  /** Receives the refreshed MCP tool list when it differs from the previous list. */
  onToolsChanged: (tools: Tool[]) => void;
  /** Receives MCP transport output for recording by the caller. */
  onLog?: (line: string) => void;
}

/** One connection to an MCP, from connecting until it ends. It is never used again after that. */
export class McpSession {
  private readonly options: McpSessionOptions;
  private readonly endController = new AbortController();
  private readonly client: Client;
  private readonly http: ReturnType<typeof createTransport>['http'];
  private readonly transport: ReturnType<typeof createTransport>['transport'];
  private readonly health: HealthCheck;
  private readonly request: { signal: AbortSignal; timeout: number };
  /** The exact definitions from the MCP. The SDK needs them to send a call only once. */
  private definitions = new Map<string, ToolDefinition>();
  private tools: Tool[] = [];
  private connected = false;
  private refreshNeeded = false;
  private refreshing: Promise<void> | undefined;

  constructor(entry: McpEntry, options: McpSessionOptions) {
    this.options = options;
    const { http, transport } = createTransport(entry, this.endController.signal, (line) => options.onLog?.(line));
    this.http = http;
    this.client = new Client(
      { name: 'relay', version: '0.4.1' },
      {
        versionNegotiation: { mode: 'auto', ...(!http && { probe: { timeoutMs: mcpLimits.stdioProbeTimeoutMs } }) },
        inputRequired: { autoFulfill: false },
        logger: {},
      },
    );
    this.transport = transport;
    this.request = {
      signal: this.endController.signal,
      timeout: http ? mcpLimits.urlConnectTimeoutMs : mcpLimits.stdioConnectTimeoutMs,
    };
    this.health = new HealthCheck({
      probe: (): Promise<unknown> => this.probe(),
      onDead: (error: unknown): void => this.end(error),
      intervalMs: options.healthCheckIntervalMs,
    });
    this.client.setNotificationHandler('notifications/tools/list_changed', () => {
      this.refreshNeeded = true;
      this.refreshTools();
    });
    this.client.onclose = (): void => this.end(http ? mcpErrors.transportClosed() : mcpErrors.processStopped());
    this.client.onerror = (error: Error): void => {
      if (error instanceof SseError) {
        this.end(error);
      } else if (!http) {
        // For example a line on stdout that is not a valid message. The connection still works.
        options.onLog?.(error.message);
      }
    };
  }

  /** Returns the negotiated MCP protocol version, or null before negotiation. */
  get protocolVersion(): string | null {
    return this.client.getNegotiatedProtocolVersion() ?? null;
  }

  /** Returns the signal that aborts with the cause that ended the MCP session. */
  get ended(): AbortSignal {
    return this.endController.signal;
  }

  /** Connects and reads the tools. Both together must finish within the time limit. */
  async connect(): Promise<Tool[]> {
    const deadline = setTimeout(() => this.end(mcpErrors.connectionTimedOut()), this.request.timeout);
    try {
      await this.untilEnd(this.client.connect(this.transport, this.request));
      await this.listenForToolChanges();
      await this.untilEnd(this.readTools());
    } finally {
      clearTimeout(deadline);
    }
    this.endController.signal.throwIfAborted();
    this.connected = true;
    this.refreshTools();
    this.health.schedule();
    return this.tools;
  }

  /** Runs a tool call with cancellation and validated progress, distinguishing protocol failures from an unavailable connection. */
  async callTool(
    tool: string,
    args: Record<string, unknown>,
    { signal, onProgress }: ToolCallOptions,
  ): Promise<ToolResult> {
    const stream = this.http ? new AbortController() : undefined;
    const callSignal = stream ? AbortSignal.any([signal, stream.signal]) : signal;
    /** Sends the tool call with a definition so the SDK does not resend it after a header mismatch. */
    const call = (): Promise<CallToolResult> =>
      this.client.callTool(
        { name: tool, arguments: args },
        {
          signal: callSignal,
          timeout: mcpLimits.toolTimeoutMs,
          // With a definition, the SDK does not send the call a second time after a HEADER_MISMATCH.
          toolDefinition: this.definitions.get(tool) ?? { name: tool, inputSchema: { type: 'object' } },
          onprogress: (progress: Progress): undefined =>
            void (callSignal.aborted || onProgress(progressSchema.parse(progress))),
        },
      );
    let connectionFailed = false;
    this.health.callStarted();
    try {
      const result = await (this.http && stream
        ? this.http.runTool((cause) => stream.abort(mcpErrors.toolResponseStreamFailed(cause)), call)
        : this.untilEnd(call()));
      callSignal.throwIfAborted();
      return toolResultSchema.parse(result);
    } catch (error) {
      if (signal.aborted) {
        throw mcpErrors.callCancelled(error);
      }
      const cause = this.ended.aborted ? this.ended.reason : stream?.signal.aborted ? stream.signal.reason : error;
      if (!this.ended.aborted && !isConnectionError(cause)) {
        throw mcpErrors.callProtocolFailure(cause);
      }
      // A failed request says nothing about the other calls. The health check decides if the session is over.
      connectionFailed = true;
      if (this.http && this.isExpiredSession(cause)) {
        this.end(cause);
      }
      throw mcpErrors.connectionUnavailable(cause);
    } finally {
      this.health.callEnded({ connectionFailed });
    }
  }

  /** Marks the session ended with the supplied cause, without closing the transport itself. */
  end(reason: unknown): void {
    this.endController.abort(reason);
  }

  /** Ends the session and waits for transport closure, tool refresh, and health checks to finish. */
  async close(): Promise<void> {
    this.end(mcpErrors.sessionEnded());
    const closed = this.client.transport ? this.client.close() : this.transport.close();
    await Promise.all([closed, this.http?.close(), this.refreshing, this.health.stop()]);
  }

  /** Newer MCPs answer a request for their description, older ones a ping. */
  private probe(): Promise<unknown> {
    const options = { signal: this.endController.signal, timeout: this.options.healthCheckTimeoutMs };
    return this.isModern() ? this.client.discover(options) : this.client.ping(options);
  }

  /** Checks whether the negotiated MCP protocol supports the modern request and subscription behavior. */
  private isModern(): boolean {
    return this.client.getProtocolEra() === 'modern';
  }

  /** Treats an SDK HTTP 404 as an expired session only for older MCP protocols. */
  private isExpiredSession(error: unknown): boolean {
    return error instanceof SdkHttpError && error.status === 404 && !this.isModern();
  }

  /** Newer MCPs send tool updates only after the client subscribes. */
  private async listenForToolChanges(): Promise<void> {
    if (!this.isModern() || !this.client.getServerCapabilities()?.tools?.listChanged) {
      return;
    }
    const subscription = await this.untilEnd(this.client.listen({ toolsListChanged: true }, this.request));
    void subscription.closed.then((reason) => reason === 'remote' && this.end(mcpErrors.toolChangeStreamClosed()));
  }

  /** Refreshes and validates the tool list and keeps the full definitions for calls. */
  private async readTools(): Promise<void> {
    const { tools } = await this.client.listTools(undefined, { ...this.request, cacheMode: 'refresh' });
    this.tools = toolSchema.array().parse(tools);
    this.definitions = new Map(tools.map((tool) => [tool.name, tool]));
  }

  /** Runs one refresh at a time. A change during a refresh starts one more. */
  private refreshTools(): void {
    if (!this.connected || !this.refreshNeeded || this.refreshing || this.ended.aborted) {
      return;
    }
    this.refreshNeeded = false;
    const before = this.tools;
    this.refreshing = this.readTools()
      .then(() => {
        if (!this.ended.aborted && !isDeepStrictEqual(before, this.tools)) {
          this.options.onToolsChanged(this.tools);
        }
      })
      .catch((error: unknown) => this.end(error))
      .finally(() => {
        this.refreshing = undefined;
        this.refreshTools();
      });
  }

  /** Some SDK requests do not stop by themselves when the session ends. */
  private async untilEnd<T>(work: Promise<T>): Promise<T> {
    const { promise: ended, reject } = Promise.withResolvers<never>();
    /** Rejects the waiting request with the cause that ended the MCP session. */
    const onEnd = (): void => reject(this.ended.reason);
    if (this.ended.aborted) {
      onEnd();
    }
    this.ended.addEventListener('abort', onEnd, { once: true });
    try {
      return await Promise.race([ended, work]);
    } finally {
      this.ended.removeEventListener('abort', onEnd);
    }
  }
}
