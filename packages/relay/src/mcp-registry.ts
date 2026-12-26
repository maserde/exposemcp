import { isDeepStrictEqual } from 'node:util';
import { CallError, type McpSummary, type ToolResult } from '@exposemcp/shared';
import type { Logger } from 'pino';
import type { McpEntry } from './config/parse-mcp-config.ts';
import type { ToolCall } from './hub-connection/hub-connection.ts';
import { McpConnection } from './mcp/mcp-connection.ts';
import { errorStackFrames, mcpErrorForLog } from './mcp/mcp-errors.ts';

interface RegisteredMcp {
  entry: McpEntry;
  connection: McpConnection;
}

/** The MCPs of this Relay. A change of `mcp.json` restarts only the MCPs that changed (BE-04). */
export class McpRegistry {
  readonly #logger: Logger;
  readonly #onChange: () => void;
  readonly #mcps = new Map<string, RegisteredMcp>();
  readonly #stopping = new Map<string, Promise<void>>();
  #closed = false;

  constructor(logger: Logger, onChange: () => void) {
    this.#logger = logger;
    this.#onChange = onChange;
  }

  /** Applies changed entries without replacing connections for unchanged entries. */
  apply(entries: McpEntry[]): void {
    if (this.#closed) {
      return;
    }
    const wanted = new Map(entries.map((entry) => [entry.name, entry]));
    for (const [name, { entry, connection }] of this.#mcps) {
      if (!isDeepStrictEqual(wanted.get(name), entry)) {
        this.#mcps.delete(name);
        this.#stop(connection);
      }
    }
    for (const [name, entry] of wanted) {
      if (!this.#mcps.has(name)) {
        this.#mcps.set(name, { entry, connection: this.#start(entry) });
      }
    }
    this.#onChange();
  }

  mcps(): McpSummary[] {
    return [...this.#mcps.values()].map(({ connection }) => connection.summary());
  }

  async callTool({ mcp, tool, arguments: args, signal, onProgress }: ToolCall): Promise<ToolResult> {
    const registered = this.#mcps.get(mcp);
    if (!registered) {
      throw new CallError('mcp_not_found', `This Relay has no MCP named "${mcp}".`);
    }
    return registered.connection.callTool(tool, args, { signal, onProgress });
  }

  /** Closes running and retired connections. */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([
      ...this.#stopping.values(),
      ...[...this.#mcps.values()].map(({ connection }) => connection.close()),
    ]);
  }

  /** Starts after any prior connection for the same MCP finishes closing. */
  #start(entry: McpEntry): McpConnection {
    const { name } = entry;
    const connection = new McpConnection(entry, { logger: this.#logger, startAfter: this.#stopping.get(name) });
    connection.onChange(() => {
      if (!this.#closed && this.#mcps.get(name)?.connection === connection) {
        this.#onChange();
      }
    });
    return connection;
  }

  /** Tracks each retired connection until it releases the transport. */
  #stop(connection: McpConnection): void {
    const mcp = connection.name;
    const stopping = connection
      .close()
      .catch((error: unknown): void => {
        this.#logger.warn(
          { event: 'mcp_stop_failed', mcp, error: { ...mcpErrorForLog(error), stack: errorStackFrames(error) } },
          'Could not stop an MCP cleanly',
        );
      })
      .finally((): void => {
        if (this.#stopping.get(mcp) === stopping) {
          this.#stopping.delete(mcp);
        }
      });
    this.#stopping.set(mcp, stopping);
  }
}
