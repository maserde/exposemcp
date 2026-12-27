import { isDeepStrictEqual } from 'node:util';
import type { McpEntry } from '@exposemcp/relay/config/parse-mcp-config.ts';
import type { ToolCall } from '@exposemcp/relay/hub-connection/hub-connection.ts';
import { McpConnection } from '@exposemcp/relay/mcp/mcp-connection.ts';
import { mcpLogEvents } from '@exposemcp/relay/mcp/mcp-constants.ts';
import { errorStackFrames, mcpErrorForLog } from '@exposemcp/relay/mcp/mcp-error-diagnostics.ts';
import { mcpErrors } from '@exposemcp/relay/mcp/mcp-errors.ts';
import type { McpSummary, ToolResult } from '@exposemcp/shared';
import type { Logger } from 'pino';

interface RegisteredMcp {
  entry: McpEntry;
  connection: McpConnection;
}

/** The MCPs of this Relay. A change of `mcp.json` restarts only the MCPs that changed (BE-04). */
export class McpRegistry {
  private readonly logger: Logger;
  private readonly onChange: () => void;
  private readonly registeredMcps = new Map<string, RegisteredMcp>();
  private readonly stopping = new Map<string, Promise<void>>();
  private closed = false;

  constructor(logger: Logger, onChange: () => void) {
    this.logger = logger;
    this.onChange = onChange;
  }

  /** Applies changed entries without replacing connections for unchanged entries. */
  apply(entries: McpEntry[]): void {
    if (this.closed) {
      return;
    }
    const wanted = new Map(entries.map((entry) => [entry.name, entry]));
    for (const [name, { entry, connection }] of this.registeredMcps) {
      if (!isDeepStrictEqual(wanted.get(name), entry)) {
        this.registeredMcps.delete(name);
        this.stop(connection);
      }
    }
    for (const [name, entry] of wanted) {
      if (!this.registeredMcps.has(name)) {
        this.registeredMcps.set(name, { entry, connection: this.start(entry) });
      }
    }
    this.onChange();
  }

  /** Returns independent snapshots of all registered MCPs, including those that are offline. */
  mcps(): McpSummary[] {
    return [...this.registeredMcps.values()].map(({ connection }) => connection.summary());
  }

  /** Dispatches a call to the registered MCP, throwing if the name is unknown. */
  async callTool({ mcp, tool, arguments: args, signal, onProgress }: ToolCall): Promise<ToolResult> {
    const registered = this.registeredMcps.get(mcp);
    if (!registered) {
      throw mcpErrors.mcpNotFound(mcp);
    }
    return registered.connection.callTool(tool, args, { signal, onProgress });
  }

  /** Closes running and retired connections. */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([
      ...this.stopping.values(),
      ...[...this.registeredMcps.values()].map(({ connection }) => connection.close()),
    ]);
  }

  /** Starts after any prior connection for the same MCP finishes closing. */
  private start(entry: McpEntry): McpConnection {
    const { name } = entry;
    const connection = new McpConnection(entry, { logger: this.logger, startAfter: this.stopping.get(name) });
    connection.onChange(() => {
      if (!this.closed && this.registeredMcps.get(name)?.connection === connection) {
        this.onChange();
      }
    });
    return connection;
  }

  /** Tracks each retired connection until it releases the transport. */
  private stop(connection: McpConnection): void {
    const mcp = connection.name;
    const stopping = connection
      .close()
      .catch((error: unknown): void => {
        this.logger.warn(
          {
            event: mcpLogEvents.stopFailed.event,
            mcp,
            error: { ...mcpErrorForLog(error), stack: errorStackFrames(error) },
          },
          mcpLogEvents.stopFailed.message,
        );
      })
      .finally((): void => {
        if (this.stopping.get(mcp) === stopping) {
          this.stopping.delete(mcp);
        }
      });
    this.stopping.set(mcp, stopping);
  }
}
