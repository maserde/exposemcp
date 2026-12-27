import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { McpEntry } from '@exposemcp/relay/config/parse-mcp-config.ts';
import type { LogEvent, McpSummary, ToolResult } from '@exposemcp/shared';
import type { Logger } from 'pino';
import { mcpLimits, mcpLogEvents } from './mcp-constants.ts';
import { connectionErrorForLog, mcpErrorForLog, mcpLogFilter } from './mcp-error-diagnostics.ts';
import { mcpErrors } from './mcp-errors.ts';
import { McpSession, type ToolCallOptions } from './mcp-session.ts';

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
  private readonly entry: McpEntry;
  private readonly options: Required<Omit<McpConnectionOptions, 'startAfter'>>;
  private readonly stop = new AbortController();
  private readonly listeners = new Set<() => void>();
  private readonly done: Promise<void>;
  private currentSummary: McpSummary;
  private session: McpSession | undefined;

  constructor(
    entry: McpEntry,
    {
      logger,
      healthCheckIntervalMs = mcpLimits.healthCheckIntervalMs,
      healthCheckTimeoutMs = mcpLimits.healthCheckTimeoutMs,
      startAfter,
    }: McpConnectionOptions,
  ) {
    this.name = entry.name;
    this.entry = entry;
    this.options = { logger, healthCheckIntervalMs, healthCheckTimeoutMs };
    this.currentSummary = this.offline();
    this.done = (startAfter ?? Promise.resolve()).then(() => this.run());
  }

  /** Returns a copy of the latest MCP status and tools that callers can change safely. */
  summary(): McpSummary {
    return structuredClone(this.currentSummary);
  }

  /** Registers a listener for future MCP summary changes without sending an initial snapshot. */
  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  /** Calls the tool on the current MCP session, rejecting cancellation or an unavailable connection. */
  async callTool(tool: string, args: Record<string, unknown>, options: ToolCallOptions): Promise<ToolResult> {
    if (options.signal.aborted) {
      throw mcpErrors.callCancelled(options.signal.reason);
    }
    const session = this.session;
    if (!session || session.ended.aborted || this.currentSummary.status === 'offline') {
      const cause = session?.ended.reason ?? mcpErrors.mcpOffline();
      throw mcpErrors.connectionUnavailable(cause);
    }
    return session.callTool(tool, args, options);
  }

  /** Also ends the calls that are still open. */
  close(): Promise<void> {
    const reason = mcpErrors.relayClosedConnection();
    this.stop.abort(reason);
    this.session?.end(reason);
    return this.done;
  }

  /** Reconnects until the MCP is stopped, resetting retry backoff after a session reaches online status. */
  private async run(): Promise<void> {
    let failures = 0;
    while (!this.stop.signal.aborted) {
      const wasOnline = await this.runSession(failures);
      failures = wasOnline ? 1 : failures + 1;
      await this.waitBeforeRetry(failures);
    }
  }

  /** Runs one session until it ends, and returns if it was online. */
  private async runSession(earlierFailures: number): Promise<boolean> {
    const { logger, healthCheckIntervalMs, healthCheckTimeoutMs } = this.options;
    const isStdio = 'command' in this.entry;
    const hideOutput = !isStdio && this.entry.hasManagedSecrets;
    const filter = mcpLogFilter(this.entry);
    const lastOutput: string[] = [];
    const session = new McpSession(this.entry, {
      healthCheckIntervalMs,
      healthCheckTimeoutMs,
      onLog: (text: string): void => {
        if (hideOutput) {
          return;
        }
        const line = filter(text).slice(0, mcpLimits.maxOutputLineChars);
        logger.debug({ event: mcpLogEvents.output.event, mcp: this.name, line }, mcpLogEvents.output.message);
        lastOutput.push(line);
        if (lastOutput.length > mcpLimits.maxOutputLines) {
          lastOutput.shift();
        }
      },
      onToolsChanged: (tools: McpSummary['tools']): void => {
        logger.info({ event: mcpLogEvents.toolsChanged.event, mcp: this.name }, mcpLogEvents.toolsChanged.message);
        this.update({ ...this.currentSummary, tools });
      },
    });
    /** Logs a failed MCP session with masked diagnostics unless the connection was stopped intentionally. */
    const logEnd = ({ event, message }: LogEvent, error: unknown, level: 'warn' | 'debug'): void => {
      if (!this.stop.signal.aborted) {
        logger[level](
          {
            event,
            mcp: this.name,
            error: hideOutput ? mcpErrorForLog(error) : connectionErrorForLog(error, filter),
            ...(isStdio && { lastOutput }),
          },
          message,
        );
      }
    };
    this.session = session;
    let online = false;
    logger[earlierFailures === 0 ? 'info' : 'debug'](
      { event: mcpLogEvents.connecting.event, mcp: this.name },
      mcpLogEvents.connecting.message,
    );
    try {
      const tools = await session.connect();
      online = true;
      logger.info({ event: mcpLogEvents.connected.event, mcp: this.name }, mcpLogEvents.connected.message);
      this.update({ name: this.name, status: 'online', protocolVersion: session.protocolVersion, tools });
      if (!session.ended.aborted) {
        await once(session.ended, 'abort');
      }
      logEnd(mcpLogEvents.disconnected, session.ended.reason, 'warn');
    } catch (error) {
      // An MCP that stays offline is reported once, not at every attempt.
      logEnd(mcpLogEvents.connectFailed, session.ended.reason ?? error, earlierFailures === 0 ? 'warn' : 'debug');
    } finally {
      this.session = undefined;
      if (online) {
        this.update(this.offline());
      }
      await session.close();
    }
    return online;
  }

  /** Waits a little longer after each failure. The random part keeps several MCPs from trying at the same moment. */
  private async waitBeforeRetry(failures: number): Promise<void> {
    const wait = Math.min(
      mcpLimits.maxRetryMs,
      mcpLimits.firstRetryMs * mcpLimits.retryBackoffFactor ** (failures - 1),
    );
    await sleep(Math.min(mcpLimits.maxRetryMs, wait * (1 + Math.random() / mcpLimits.retryJitterDivisor)), undefined, {
      signal: this.stop.signal,
    }).catch((error: unknown) => {
      if (!this.stop.signal.aborted) {
        throw error;
      }
    });
  }

  /** Returns an offline summary with no active protocol or reported tools. */
  private offline(): McpSummary {
    return { name: this.entry.name, status: 'offline', protocolVersion: null, tools: [] };
  }

  /** Stores the new MCP summary and notifies every listener even if one fails. */
  private update(summary: McpSummary): void {
    this.currentSummary = summary;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        this.options.logger.warn(
          { event: mcpLogEvents.listenerFailed.event, mcp: this.name, error },
          mcpLogEvents.listenerFailed.message,
        );
      }
    }
  }
}
