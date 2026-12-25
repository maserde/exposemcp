import { isDeepStrictEqual } from 'node:util';
import { CallError, type Launch, type McpSummary, type PrivateAddress, type ToolResult } from '@mcp-platform/shared';
import type { Logger } from 'pino';
import type { McpEntry } from './config/parse-mcp-config.ts';
import type { ToolCall } from './hub-connection/hub-connection.ts';
import type { McpSessionEntry } from './mcp/create-transport.ts';
import { McpConnection } from './mcp/mcp-connection.ts';

interface RunningMcp {
  entry: McpEntry;
  connection: McpConnection;
}

interface Containers {
  socketPath: string;
  allowedAddresses: (mcp: string) => PrivateAddress[];
}

/** The MCPs of this Relay. A change of `mcp.json` restarts only the MCPs that changed (BE-04). */
export class McpRegistry {
  readonly #logger: Logger;
  readonly #onChange: () => void;
  readonly #containers?: Containers;
  readonly #running = new Map<string, RunningMcp>();
  readonly #stopping = new Map<string, Promise<void>>();

  constructor(logger: Logger, onChange: () => void, containers?: Containers) {
    this.#logger = logger;
    this.#onChange = onChange;
    this.#containers = containers;
  }

  /** Applies changed entries without replacing connections for unchanged entries. */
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
      if (!this.#running.has(entry.name)) {
        this.#start(entry);
      }
    }
    this.#onChange();
  }

  /** Rebuilds the launch from the current approvals without changing the entry. */
  restart(mcp: string): void {
    const running = this.#running.get(mcp);
    if (!running) {
      return;
    }
    this.#running.delete(mcp);
    this.#stop(running.connection);
    this.#start(running.entry);
    this.#onChange();
  }

  /** Maps an entry to a connection or reports why the Relay cannot run it. */
  #sessionEntry(entry: McpEntry): McpSessionEntry | undefined {
    if ('url' in entry) {
      return entry;
    }
    const { name, args = [], env = {} } = entry;
    const context = { event: 'mcp_not_supported', mcp: name };
    if ('runtime' in entry && entry.runtime === 'host') {
      this.#logger.warn(context, 'Host MCPs are not supported yet.');
      return;
    }
    const containers = this.#containers;
    if (!containers) {
      this.#logger.warn(context, 'This version of the Relay can only use MCPs with a "url"');
      return;
    }
    let source: Launch['source'];
    if ('image' in entry) {
      source = { type: 'image', image: entry.image, args };
    } else if (entry.command === 'npx' || entry.command === 'uvx') {
      source = { type: 'package', command: entry.command, args };
    } else {
      this.#logger.warn(
        context,
        'Only "npx" and "uvx" can run in a container. Use an "image" entry, or "runtime": "host".',
      );
      return;
    }
    return {
      name,
      socketPath: containers.socketPath,
      launch: { mcp: name, source, env, allow: structuredClone(containers.allowedAddresses(name)) },
    };
  }

  /** Starts after any prior connection for the same MCP finishes closing. */
  #start(entry: McpEntry): void {
    const sessionEntry = this.#sessionEntry(entry);
    if (!sessionEntry) {
      return;
    }
    const connection = new McpConnection(sessionEntry, {
      logger: this.#logger,
      startAfter: this.#stopping.get(entry.name),
    });
    connection.onChange(() => {
      if (this.#running.get(entry.name)?.connection === connection) {
        this.#onChange();
      }
    });
    this.#running.set(entry.name, { entry, connection });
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

  /** Closes running and retired connections. */
  async close(): Promise<void> {
    await Promise.all([
      ...this.#stopping.values(),
      ...[...this.#running.values()].map(({ connection }) => connection.close()),
    ]);
  }

  /** Tracks each retired connection until it releases the transport. */
  #stop(connection: McpConnection): void {
    const mcp = connection.name;
    const stopping = connection
      .close()
      .catch((error: unknown) => {
        this.#logger.warn({ event: 'mcp_stop_failed', mcp, error }, 'Could not stop an MCP cleanly');
      })
      .finally(() => {
        if (this.#stopping.get(mcp) === stopping) {
          this.#stopping.delete(mcp);
        }
      });
    this.#stopping.set(mcp, stopping);
  }
}
