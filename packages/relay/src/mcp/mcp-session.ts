import { isDeepStrictEqual } from 'node:util';
import {
  CallError,
  type Progress,
  progressSchema,
  type Tool,
  type ToolResult,
  toolResultSchema,
  toolSchema,
} from '@mcp-platform/shared';
import {
  Client,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  SseError,
  type Tool as ToolDefinition,
} from '@modelcontextprotocol/client';
import type { McpUrlEntry } from '../config/parse-mcp-config.ts';
import { createTransport } from './create-transport.ts';
import { HealthCheck } from './health-check.ts';
import { isConnectionError } from './mcp-errors.ts';
import { mcpHttp } from './mcp-http.ts';

const CONNECT_TIMEOUT_MS = 30_000;
const TOOL_TIMEOUT_MS = 2 * 60 * 60 * 1_000;

export interface ToolCallOptions {
  signal: AbortSignal;
  onProgress: (progress: Progress) => void;
}

export interface McpSessionOptions {
  healthCheckIntervalMs: number;
  healthCheckTimeoutMs: number;
  onToolsChanged: (tools: Tool[]) => void;
}

/** One connection to an MCP, from connecting until it ends. It is never used again after that. */
export class McpSession {
  readonly #options: McpSessionOptions;
  readonly #end = new AbortController();
  readonly #client = new Client(
    { name: 'relay', version: '0.1.0' },
    { versionNegotiation: { mode: 'auto' }, inputRequired: { autoFulfill: false }, logger: {} },
  );
  readonly #http: ReturnType<typeof mcpHttp>;
  readonly #transport: ReturnType<typeof createTransport>;
  readonly #health: HealthCheck;
  readonly #request = { signal: this.#end.signal, timeout: CONNECT_TIMEOUT_MS };
  /** The exact definitions from the MCP. The SDK needs them to send a call only once. */
  #definitions = new Map<string, ToolDefinition>();
  #tools: Tool[] = [];
  #connected = false;
  #refreshNeeded = false;
  #refreshing: Promise<void> | undefined;

  constructor(entry: McpUrlEntry, options: McpSessionOptions) {
    this.#options = options;
    this.#http = mcpHttp(new URL(entry.url), this.#end.signal);
    this.#transport = createTransport(entry, this.#http);
    this.#health = new HealthCheck({
      probe: () => this.#probe(),
      onDead: (error) => this.end(error),
      intervalMs: options.healthCheckIntervalMs,
    });
    this.#client.setNotificationHandler('notifications/tools/list_changed', () => {
      this.#refreshNeeded = true;
      this.#refreshTools();
    });
    this.#client.onclose = () => this.end(connectionClosed('MCP transport closed.'));
    // This error is about the one stream that all calls share. An error of a single request arrives at its call.
    this.#client.onerror = (error) => error instanceof SseError && this.end(error);
  }

  get protocolVersion(): string | null {
    return this.#client.getNegotiatedProtocolVersion() ?? null;
  }

  /** Aborts when the session is over. The reason is the real cause. */
  get ended(): AbortSignal {
    return this.#end.signal;
  }

  /** Connects and reads the tools. Both together must finish within the time limit. */
  async connect(): Promise<Tool[]> {
    const deadline = setTimeout(
      () => this.end(new SdkError(SdkErrorCode.RequestTimeout, 'MCP connection timed out.')),
      CONNECT_TIMEOUT_MS,
    );
    try {
      await this.#untilEnd(this.#client.connect(this.#transport, this.#request));
      await this.#listenForToolChanges();
      await this.#untilEnd(this.#readTools());
    } finally {
      clearTimeout(deadline);
    }
    this.#end.signal.throwIfAborted();
    this.#connected = true;
    this.#refreshTools();
    this.#health.schedule();
    return this.#tools;
  }

  async callTool(
    tool: string,
    args: Record<string, unknown>,
    { signal, onProgress }: ToolCallOptions,
  ): Promise<ToolResult> {
    const stream = new AbortController();
    const callSignal = AbortSignal.any([signal, stream.signal]);
    const onStreamError = (cause: unknown) => stream.abort(connectionClosed('MCP tool response stream failed.', cause));
    let connectionFailed = false;
    this.#health.callStarted();
    try {
      const result = await this.#http.runTool(onStreamError, () =>
        this.#client.callTool(
          { name: tool, arguments: args },
          {
            signal: callSignal,
            timeout: TOOL_TIMEOUT_MS,
            // With a definition, the SDK does not send the call a second time after a HEADER_MISMATCH.
            toolDefinition: this.#definitions.get(tool) ?? { name: tool, inputSchema: { type: 'object' } },
            onprogress: (progress) => void (callSignal.aborted || onProgress(progressSchema.parse(progress))),
          },
        ),
      );
      callSignal.throwIfAborted();
      return toolResultSchema.parse(result);
    } catch (error) {
      if (signal.aborted) {
        throw new CallError('cancelled', 'MCP tool call was cancelled.', { cause: error });
      }
      const cause = this.ended.aborted ? this.ended.reason : stream.signal.aborted ? stream.signal.reason : error;
      if (!this.ended.aborted && !isConnectionError(cause)) {
        throw new CallError('internal_error', 'MCP tool call failed at the protocol level.', { cause });
      }
      // A failed request says nothing about the other calls. The health check decides if the session is over.
      connectionFailed = true;
      if (this.#isExpiredSession(cause)) {
        this.end(cause);
      }
      throw new CallError('mcp_unavailable', 'MCP connection is unavailable.', { cause });
    } finally {
      this.#health.callEnded({ connectionFailed });
    }
  }

  end(reason: unknown): void {
    this.#end.abort(reason);
  }

  async close(): Promise<void> {
    this.end(connectionClosed('MCP session ended.'));
    const closed = this.#client.transport ? this.#client.close() : this.#transport.close();
    await Promise.all([closed, this.#http.close(), this.#refreshing, this.#health.stop()]);
  }

  /** Newer MCPs answer a request for their description, older ones a ping. */
  #probe(): Promise<unknown> {
    const options = { signal: this.#end.signal, timeout: this.#options.healthCheckTimeoutMs };
    return this.#isModern() ? this.#client.discover(options) : this.#client.ping(options);
  }

  #isModern(): boolean {
    return this.#client.getProtocolEra() === 'modern';
  }

  #isExpiredSession(error: unknown): boolean {
    return error instanceof SdkHttpError && error.status === 404 && !this.#isModern();
  }

  /** Newer MCPs report changes on a separate stream, which the client must open. */
  async #listenForToolChanges(): Promise<void> {
    if (!this.#isModern() || !this.#client.getServerCapabilities()?.tools?.listChanged) {
      return;
    }
    const subscription = await this.#untilEnd(this.#client.listen({ toolsListChanged: true }, this.#request));
    void subscription.closed.then(
      (reason) => reason === 'remote' && this.end(connectionClosed('MCP tool-change stream closed.')),
    );
  }

  async #readTools(): Promise<void> {
    const { tools } = await this.#client.listTools(undefined, { ...this.#request, cacheMode: 'refresh' });
    this.#tools = toolSchema.array().parse(tools);
    this.#definitions = new Map(tools.map((tool) => [tool.name, tool]));
  }

  /** Runs one refresh at a time. A change during a refresh starts one more. */
  #refreshTools(): void {
    if (!this.#connected || !this.#refreshNeeded || this.#refreshing || this.ended.aborted) {
      return;
    }
    this.#refreshNeeded = false;
    const before = this.#tools;
    this.#refreshing = this.#readTools()
      .then(() => {
        if (!this.ended.aborted && !isDeepStrictEqual(before, this.#tools)) {
          this.#options.onToolsChanged(this.#tools);
        }
      })
      .catch((error: unknown) => this.end(error))
      .finally(() => {
        this.#refreshing = undefined;
        this.#refreshTools();
      });
  }

  /** Some SDK requests do not stop by themselves when the session ends. */
  async #untilEnd<T>(work: Promise<T>): Promise<T> {
    const { promise: ended, reject } = Promise.withResolvers<never>();
    const onEnd = () => reject(this.ended.reason);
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

export function connectionClosed(message: string, cause?: unknown): SdkError {
  return new SdkError(SdkErrorCode.ConnectionClosed, message, undefined, { cause });
}
