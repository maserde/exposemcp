import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  Client,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  SseError,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  type Tool,
} from '@modelcontextprotocol/client';
import { CallError, progressSchema, toolResultSchema, toolSchema } from '@mcp-platform/shared';
import type { McpSummary, Progress, ToolResult } from '@mcp-platform/shared';
import type { Logger } from 'pino';
import type { McpUrlEntry } from '../config/parse-mcp-config.ts';
import { isConnectionError, mcpErrorForLog } from './mcp-errors.ts';
import { mcpHttp } from './mcp-http.ts';

const CONNECT_TIMEOUT_MS = 30_000;
const TOOL_TIMEOUT_MS = 2 * 60 * 60 * 1_000;

interface ConnectMcpOptions {
  logger: Logger;
  /** Override the production health timings in tests. */
  healthCheckIntervalMs?: number;
  healthCheckTimeoutMs?: number;
}

interface ToolCallOptions {
  signal: AbortSignal;
  onProgress: (progress: Progress) => void;
}

export interface McpConnection {
  readonly name: string;
  summary(): McpSummary;
  callTool(tool: string, args: Record<string, unknown>, options: ToolCallOptions): Promise<ToolResult>;
  onChange(listener: () => void): void;
  close(): Promise<void>;
}

interface Session {
  controller: AbortController;
  signal: AbortSignal;
  client: Client;
  http: ReturnType<typeof mcpHttp>;
  definitions: Map<string, Tool>;
  refreshNeeded: boolean;
  refreshing?: Promise<void>;
  openCalls: number;
  checkAfterCalls: boolean;
  healthTimer?: NodeJS.Timeout;
  healthCheck?: Promise<void>;
}

class RelayMcpConnection implements McpConnection {
  readonly name: string;
  readonly #entry: McpUrlEntry;
  readonly #logger: Logger;
  readonly #healthInterval: number;
  readonly #healthTimeout: number;
  readonly #stop = new AbortController();
  readonly #listeners = new Set<() => void>();
  readonly #done: Promise<void>;
  #current: McpSummary;
  #session?: Session;

  constructor(entry: McpUrlEntry, { logger, healthCheckIntervalMs = 15_000, healthCheckTimeoutMs = 10_000 }: ConnectMcpOptions) {
    this.name = entry.name;
    this.#entry = entry;
    this.#logger = logger;
    this.#healthInterval = healthCheckIntervalMs;
    this.#healthTimeout = healthCheckTimeoutMs;
    this.#current = { name: this.name, status: 'offline', protocolVersion: null, tools: [] };
    this.#done = Promise.resolve().then(() => this.#run());
  }

  summary(): McpSummary {
    return structuredClone(this.#current);
  }

  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  close(): Promise<void> {
    this.#stop.abort(new SdkError(SdkErrorCode.ConnectionClosed, 'The Relay closed the MCP connection.'));
    return this.#done;
  }

  /** Keep transport failures local to the call unless they prove a legacy session expired. */
  async callTool(tool: string, args: Record<string, unknown>, { signal, onProgress }: ToolCallOptions): Promise<ToolResult> {
    if (signal.aborted) {
      throw new CallError('cancelled', 'MCP tool call was cancelled.', { cause: signal.reason });
    }
    const session = this.#session;
    if (!session || session.signal.aborted || this.#current.status === 'offline') {
      const cause = session?.signal.reason ?? new SdkError(SdkErrorCode.NotConnected, 'The MCP is offline.');
      throw new CallError('mcp_unavailable', 'MCP connection is unavailable.', { cause });
    }
    const stream = new AbortController();
    const callSignal = AbortSignal.any([signal, stream.signal]);
    let checkNow = false;
    session.openCalls += 1;
    if (session.healthCheck) {
      session.checkAfterCalls = true;
    }
    try {
      const result = await session.http.runTool((error) => {
        stream.abort(new SdkError(SdkErrorCode.ConnectionClosed, 'MCP tool response stream failed.', undefined, { cause: error }));
      }, () => session.client.callTool({ name: tool, arguments: args }, {
        signal: callSignal,
        timeout: TOOL_TIMEOUT_MS,
        // An explicit definition disables the SDK's tools/call replay on HEADER_MISMATCH.
        toolDefinition: session.definitions.get(tool) ?? { name: tool, inputSchema: { type: 'object' } },
        onprogress(progress) {
          if (!callSignal.aborted) {
            onProgress(progressSchema.parse(progress));
          }
        },
      }));
      callSignal.throwIfAborted();
      return toolResultSchema.parse(result);
    } catch (error) {
      if (signal.aborted) {
        throw new CallError('cancelled', 'MCP tool call was cancelled.', { cause: error });
      }
      const cause = session.signal.aborted ? session.signal.reason : (stream.signal.aborted ? stream.signal.reason : error);
      if (session.signal.aborted || isConnectionError(cause)) {
        if (cause instanceof SdkHttpError && cause.status === 404 && session.client.getProtocolEra() === 'legacy') {
          session.controller.abort(cause);
        } else {
          checkNow = true;
        }
        throw new CallError('mcp_unavailable', 'MCP connection is unavailable.', { cause });
      }
      throw new CallError('internal_error', 'MCP tool call failed at the protocol level.', { cause });
    } finally {
      session.openCalls -= 1;
      if (checkNow || (session.openCalls === 0 && session.checkAfterCalls)) {
        this.#startHealthCheck(session);
      }
    }
  }

  async #run(): Promise<void> {
    let failures = 0;
    while (!this.#stop.signal.aborted) {
      try {
        await this.#runSession();
      } catch (error) {
        if (this.#current.status === 'online') {
          this.#current = { name: this.name, status: 'offline', protocolVersion: null, tools: [] };
          if (!this.#stop.signal.aborted) {
            this.#logger.warn({ event: 'mcp_disconnected', mcp: this.name, error: mcpErrorForLog(error) }, 'Disconnected from the MCP');
          }
          this.#emitChange();
          failures = 0;
        } else if (!this.#stop.signal.aborted) {
          const level = failures === 0 ? 'warn' : 'debug';
          this.#logger[level]({ event: 'mcp_connect_failed', mcp: this.name, error: mcpErrorForLog(error) }, 'Could not connect to the MCP');
        }
      }
      if (!this.#stop.signal.aborted) {
        const backoff = Math.min(30_000, 1_000 * 2 ** Math.min(failures, 5));
        const retryIn = Math.min(30_000, backoff + Math.floor(Math.random() * backoff / 4));
        failures += 1;
        try {
          await delay(retryIn, undefined, { signal: this.#stop.signal });
        } catch (error) {
          if (!this.#stop.signal.aborted) {
            throw error;
          }
        }
      }
    }
  }

  async #runSession(): Promise<void> {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.#stop.signal]);
    const client = new Client({ name: 'relay', version: '0.1.0' }, {
      versionNegotiation: { mode: 'auto' },
      inputRequired: { autoFulfill: false },
      logger: {},
    });
    const http = mcpHttp(new URL(this.#entry.url), signal);
    const session: Session = {
      controller, signal, client, http, definitions: new Map(), refreshNeeded: false, openCalls: 0, checkAfterCalls: false,
    };
    client.setNotificationHandler('notifications/tools/list_changed', () => {
      session.refreshNeeded = true;
      this.#queueRefresh(session);
    });
    this.#session = session;
    const transportOptions = { redirectPolicy: 'same-origin' as const, requestInit: { headers: this.#entry.headers } };
    const transport = this.#entry.type === 'sse'
      ? new SSEClientTransport(http.url, {
        ...transportOptions,
        async fetch(url, init) {
          const response = await http.fetch(url, init);
          // Legacy SSE otherwise appends the raw HTTP error body to a plain Error.
          if (init?.method === 'POST' && response.status >= 400) {
            await response.body?.cancel();
            throw new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, `MCP endpoint returned HTTP ${response.status}.`, { status: response.status });
          }
          return response;
        },
      })
      : new StreamableHTTPClientTransport(http.url, { ...transportOptions, fetch: http.fetch });
    const ended = Promise.withResolvers<never>();
    const rejectOnAbort = () => ended.reject(signal.reason);
    signal.addEventListener('abort', rejectOnAbort, { once: true });
    client.onclose = () => controller.abort(new SdkError(SdkErrorCode.ConnectionClosed, 'MCP transport closed.'));
    client.onerror = (error) => {
      // EventSource errors are for the shared legacy SSE stream, not individual POST requests.
      if (error instanceof SseError) {
        controller.abort(error);
      }
    };
    const deadline = setTimeout(() => {
      controller.abort(new SdkError(SdkErrorCode.RequestTimeout, 'MCP connection timed out.'));
    }, CONNECT_TIMEOUT_MS);
    try {
      await Promise.race([ended.promise, client.connect(transport, { signal, timeout: CONNECT_TIMEOUT_MS })]);
      if (client.getProtocolEra() === 'modern' && client.getServerCapabilities()?.tools?.listChanged) {
        const subscription = await Promise.race([ended.promise, client.listen({ toolsListChanged: true }, {
          signal, timeout: CONNECT_TIMEOUT_MS,
        })]);
        void subscription.closed.then((reason) => {
          if (reason === 'remote' && !signal.aborted) {
            controller.abort(new SdkError(SdkErrorCode.ConnectionClosed, 'MCP tool-change stream closed.'));
          }
        });
      }
      const tools = await Promise.race([ended.promise, this.#readTools(session)]);
      clearTimeout(deadline);
      signal.throwIfAborted();
      this.#current = {
        name: this.name,
        status: 'online',
        protocolVersion: client.getNegotiatedProtocolVersion() ?? null,
        tools,
      };
      this.#logger.info({ event: 'mcp_connected', mcp: this.name }, 'Connected to the MCP');
      this.#emitChange();
      this.#queueRefresh(session);
      this.#scheduleHealthCheck(session);
      await ended.promise;
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    } finally {
      clearTimeout(deadline);
      clearTimeout(session.healthTimer);
      signal.removeEventListener('abort', rejectOnAbort);
      this.#session = undefined;
      controller.abort(new SdkError(SdkErrorCode.ConnectionClosed, 'MCP session ended.'));
      const closeTransport = client.transport ? client.close() : transport.close();
      await Promise.all([closeTransport, http.close(), session.refreshing, session.healthCheck]);
    }
  }

  #scheduleHealthCheck(session: Session): void {
    if (session.signal.aborted) {
      return;
    }
    session.healthTimer = setTimeout(() => {
      if (session.openCalls > 0) {
        session.checkAfterCalls = true;
      } else {
        this.#startHealthCheck(session);
      }
    }, this.#healthInterval);
  }

  /** A probe that overlaps tool work cannot decide whether the session is dead. */
  #startHealthCheck(session: Session): void {
    if (session.signal.aborted || session.healthCheck) {
      return;
    }
    clearTimeout(session.healthTimer);
    session.checkAfterCalls = session.openCalls > 0;
    const options = { signal: session.signal, timeout: this.#healthTimeout };
    const probe = session.client.getProtocolEra() === 'modern' ? session.client.discover(options) : session.client.ping(options);
    session.healthCheck = probe.catch((error: unknown) => {
      if (!session.signal.aborted && !session.checkAfterCalls) {
        session.controller.abort(error);
      }
    }).then(() => {
      session.healthCheck = undefined;
      if (session.checkAfterCalls) {
        if (session.openCalls === 0) {
          this.#startHealthCheck(session);
        }
      } else {
        this.#scheduleHealthCheck(session);
      }
    });
  }

  async #readTools(session: Session): Promise<McpSummary['tools']> {
    const { tools } = await session.client.listTools(undefined, {
      signal: session.signal, timeout: CONNECT_TIMEOUT_MS, cacheMode: 'refresh',
    });
    const summary = toolSchema.array().parse(tools);
    session.definitions = new Map(tools.map((tool) => [tool.name, tool]));
    return summary;
  }

  /** Serialize refreshes; a change during a refresh requests one more read. */
  #queueRefresh(session: Session): void {
    if (session.signal.aborted || session.refreshing || !session.refreshNeeded || this.#current.status !== 'online') {
      return;
    }
    session.refreshNeeded = false;
    session.refreshing = this.#readTools(session).then((tools) => {
      if (!session.signal.aborted && !isDeepStrictEqual(this.#current.tools, tools)) {
        this.#current = { ...this.#current, tools };
        this.#logger.info({ event: 'mcp_tools_changed', mcp: this.name }, 'MCP tool list changed');
        this.#emitChange();
      }
    }).catch((error: unknown) => {
      if (!session.signal.aborted) {
        session.controller.abort(error);
      }
    }).finally(() => {
      session.refreshing = undefined;
      this.#queueRefresh(session);
    });
  }

  #emitChange(): void {
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch (error) {
        this.#logger.warn({ event: 'mcp_listener_failed', mcp: this.name, error: mcpErrorForLog(error) }, 'MCP change listener failed');
      }
    }
  }
}

/** Return the initial offline connection before contacting the MCP. */
export function connectMcp(entry: McpUrlEntry, options: ConnectMcpOptions): McpConnection {
  return new RelayMcpConnection(entry, options);
}
