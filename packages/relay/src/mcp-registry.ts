import { isDeepStrictEqual } from 'node:util';
import { CallError, type McpSummary, type ToolResult } from '@mcp-platform/shared';
import type { Logger } from 'pino';
import type { McpEntry } from './config/parse-mcp-config.ts';
import type { ToolCall } from './hub-connection/hub-connection.ts';
import { McpConnection } from './mcp/mcp-connection.ts';

interface RunningMcp {
  entry: McpEntry;
  connection: McpConnection;
}

/** The MCPs of this Relay. A change of `mcp.json` restarts only the MCPs that changed (BE-04). */
export class McpRegistry {
  readonly #logger: Logger;
  readonly #onChange: () => void;
  readonly #running = new Map<string, RunningMcp>();

  constructor(logger: Logger, onChange: () => void) {
    this.#logger = logger;
    this.#onChange = onChange;
  }

  apply(entries: McpEntry[]): void {
    const wanted = new Map(entries.map((entry) => [entry.name, entry]));
    for (const [name, { entry, connection }] of this.#running) {
      if (isDeepStrictEqual(wanted.get(name), entry)) {
        continue;
      }
      this.#running.delete(name);
      this.#stop(connection);
    }
    for (const entry of entries) {
      if (this.#running.has(entry.name)) {
        continue;
      }
      if (!('url' in entry)) {
        this.#logger.warn(
          { event: 'mcp_not_supported', mcp: entry.name },
          'This version of the Relay can only use MCPs with a "url"',
        );
        continue;
      }
      const connection = new McpConnection(entry, { logger: this.#logger });
      connection.onChange(this.#onChange);
      this.#running.set(entry.name, { entry, connection });
    }
    this.#onChange();
  }

  mcps(): McpSummary[] {
    return [...this.#running.values()].map(({ connection }) => connection.summary());
  }

  async callTool({ mcp, tool, arguments: args, signal, onProgress }: ToolCall): Promise<ToolResult> {
    const running = this.#running.get(mcp);
    if (!running) {
      throw new CallError('mcp_not_found', `This Relay has no MCP named "${mcp}".`);
    }
    return running.connection.callTool(tool, args, { signal, onProgress });
  }

  async close(): Promise<void> {
    await Promise.all([...this.#running.values()].map(({ connection }) => connection.close()));
  }

  #stop(connection: McpConnection): void {
    connection
      .close()
      .catch((error: unknown) =>
        this.#logger.warn({ event: 'mcp_stop_failed', mcp: connection.name, error }, 'Could not stop an MCP cleanly'),
      );
  }
}
