import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { CallError, type McpSummary, type ToolResult } from '@mcp-platform/shared';
import { SdkError, SdkErrorCode } from '@modelcontextprotocol/client';
import type { Logger } from 'pino';
import type { McpEntry } from '../config/parse-mcp-config.ts';
import { connectionClosed, mcpErrorForLog, stdioErrorForLog, stdioLogFilter } from './mcp-errors.ts';
import { McpSession, type ToolCallOptions } from './mcp-session.ts';

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const OUTPUT_LINES = 10;
const OUTPUT_LINE_LENGTH = 2_000;

export interface McpConnectionOptions {
  logger: Logger;
  /** Shorter in tests. */
  healthCheckIntervalMs?: number;
  healthCheckTimeoutMs?: number;
  startAfter?: Promise<void>;
}

/** Keeps one MCP connected. After a lost connection it tries again until it is closed. */
export class McpConnection {
  readonly name: string;
  readonly #entry: McpEntry;
  readonly #options: Required<Omit<McpConnectionOptions, 'startAfter'>>;
  readonly #stop = new AbortController();
  readonly #listeners = new Set<() => void>();
  readonly #done: Promise<void>;
  #summary: McpSummary;
  #session: McpSession | undefined;

  constructor(
    entry: McpEntry,
    { logger, healthCheckIntervalMs = 15_000, healthCheckTimeoutMs = 10_000, startAfter }: McpConnectionOptions,
  ) {
    this.name = entry.name;
    this.#entry = entry;
    this.#options = { logger, healthCheckIntervalMs, healthCheckTimeoutMs };
    this.#summary = this.#offline();
    this.#done = (startAfter ?? Promise.resolve()).then(() => this.#run());
  }

  summary(): McpSummary {
    return structuredClone(this.#summary);
  }

  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  async callTool(tool: string, args: Record<string, unknown>, options: ToolCallOptions): Promise<ToolResult> {
    if (options.signal.aborted) {
      throw new CallError('cancelled', 'MCP tool call was cancelled.', { cause: options.signal.reason });
    }
    const session = this.#session;
    if (!session || session.ended.aborted || this.#summary.status === 'offline') {
      const cause = session?.ended.reason ?? new SdkError(SdkErrorCode.NotConnected, 'The MCP is offline.');
      throw new CallError('mcp_unavailable', 'MCP connection is unavailable.', { cause });
    }
    return session.callTool(tool, args, options);
  }

  /** Also ends the calls that are still open. */
  close(): Promise<void> {
    const reason = connectionClosed('The Relay closed the MCP connection.');
    this.#stop.abort(reason);
    this.#session?.end(reason);
    return this.#done;
  }

  async #run(): Promise<void> {
    let failures = 0;
    while (!this.#stop.signal.aborted) {
      const wasOnline = await this.#runSession(failures);
      failures = wasOnline ? 1 : failures + 1;
      await this.#waitBeforeRetry(failures);
    }
  }

  /** Runs one session until it ends, and returns if it was online. */
  async #runSession(earlierFailures: number): Promise<boolean> {
    const { logger, healthCheckIntervalMs, healthCheckTimeoutMs } = this.#options;
    const filter = 'command' in this.#entry ? stdioLogFilter(this.#entry) : undefined;
    const lastOutput: string[] = [];
    const session = new McpSession(this.#entry, {
      healthCheckIntervalMs,
      healthCheckTimeoutMs,
      onLog: (text) => {
        const line = (filter ? filter(text) : text).slice(0, OUTPUT_LINE_LENGTH);
        logger.debug({ event: 'mcp_output', mcp: this.name, line }, 'MCP output');
        lastOutput.push(line);
        if (lastOutput.length > OUTPUT_LINES) {
          lastOutput.shift();
        }
      },
      onToolsChanged: (tools) => {
        logger.info({ event: 'mcp_tools_changed', mcp: this.name }, 'MCP tool list changed');
        this.#update({ ...this.#summary, tools });
      },
    });
    const logEnd = (event: string, message: string, error: unknown, level: 'warn' | 'debug') => {
      if (!this.#stop.signal.aborted) {
        const diagnostic = filter
          ? { error: stdioErrorForLog(error, filter), lastOutput }
          : { error: mcpErrorForLog(error) };
        logger[level]({ event, mcp: this.name, ...diagnostic }, message);
      }
    };
    this.#session = session;
    let online = false;
    const message = 'Connecting to the MCP. The first start can take minutes, because it may download a package';
    logger[earlierFailures === 0 ? 'info' : 'debug']({ event: 'mcp_connecting', mcp: this.name }, message);
    try {
      const tools = await session.connect();
      online = true;
      logger.info({ event: 'mcp_connected', mcp: this.name }, 'Connected to the MCP');
      this.#update({ name: this.name, status: 'online', protocolVersion: session.protocolVersion, tools });
      if (!session.ended.aborted) {
        await once(session.ended, 'abort');
      }
      logEnd('mcp_disconnected', 'Disconnected from the MCP', session.ended.reason, 'warn');
    } catch (error) {
      // An MCP that stays offline is reported once, not at every attempt.
      logEnd(
        'mcp_connect_failed',
        'Could not connect to the MCP',
        session.ended.reason ?? error,
        earlierFailures === 0 ? 'warn' : 'debug',
      );
    } finally {
      this.#session = undefined;
      if (online) {
        this.#update(this.#offline());
      }
      await session.close();
    }
    return online;
  }

  /** Waits a little longer after each failure. The random part keeps several MCPs from trying at the same moment. */
  async #waitBeforeRetry(failures: number): Promise<void> {
    const wait = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** (failures - 1));
    await sleep(Math.min(MAX_RETRY_MS, wait * (1 + Math.random() / 4)), undefined, { signal: this.#stop.signal }).catch(
      (error: unknown) => {
        if (!this.#stop.signal.aborted) {
          throw error;
        }
      },
    );
  }

  #offline(): McpSummary {
    return { name: this.#entry.name, status: 'offline', protocolVersion: null, tools: [] };
  }

  #update(summary: McpSummary): void {
    this.#summary = summary;
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch (error) {
        this.#options.logger.warn(
          { event: 'mcp_listener_failed', mcp: this.name, error },
          'MCP change listener failed',
        );
      }
    }
  }
}
