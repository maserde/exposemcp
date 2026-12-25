import { isDeepStrictEqual } from 'node:util';
import { CallError, type Launch, type McpSummary, type PrivateAddress, type ToolResult } from '@mcp-platform/shared';
import type { Logger } from 'pino';
import { urlAddressPolicy } from './approvals/address-approvals.ts';
import { isPinned, type McpEntry, type McpUrlEntry } from './config/parse-mcp-config.ts';
import type { RunnerServer } from './host-runner/runner-server.ts';
import type { ToolCall } from './hub-connection/hub-connection.ts';
import type { McpSessionEntry } from './mcp/create-transport.ts';
import { McpConnection } from './mcp/mcp-connection.ts';

interface RegisteredMcp {
  entry: McpEntry;
  connection?: McpConnection;
  approvalNeeded?: true;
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
  readonly #runner?: Pick<RunnerServer, 'paired' | 'connection'>;
  readonly #entries = new Map<string, RegisteredMcp>();
  readonly #stopping = new Map<string, Promise<void>>();
  #closed = false;

  constructor(
    logger: Logger,
    onChange: () => void,
    containers?: Containers,
    runner?: Pick<RunnerServer, 'paired' | 'connection'>,
  ) {
    this.#logger = logger;
    this.#onChange = onChange;
    this.#containers = containers;
    this.#runner = runner;
  }

  /** Rebuilds host sessions immediately when the runner connects, disconnects, or changes. */
  runnerChanged(): void {
    for (const mcp of this.#entries.keys()) {
      this.restartHost(mcp);
    }
  }

  /** Responds to host approval changes without restarting URL or container entries. */
  restartHost(mcp: string): void {
    const entry = this.#entries.get(mcp)?.entry;
    if (entry && 'runtime' in entry && entry.runtime === 'host') {
      this.restart(mcp);
    }
  }

  /** Applies changed entries without replacing connections for unchanged entries. */
  apply(entries: McpEntry[]): void {
    if (this.#closed) {
      return;
    }
    const wanted = new Map(entries.map((entry) => [entry.name, entry]));
    for (const [name, { entry, connection }] of this.#entries) {
      if (isDeepStrictEqual(wanted.get(name), entry)) {
        continue;
      }
      this.#entries.delete(name);
      if (connection) {
        this.#stop(connection);
      }
    }
    for (const [name, entry] of wanted) {
      if (!this.#entries.has(name)) {
        const registered = { entry };
        this.#entries.set(name, registered);
        this.#start(registered, this.#sessionEntry(registered));
      }
    }
    this.#onChange();
  }

  /** Rechecks URL approvals or rebuilds the container launch without changing the entry. */
  restart(mcp: string): void {
    const registered = this.#entries.get(mcp);
    if (!registered || this.#closed) {
      return;
    }
    const sessionEntry = this.#sessionEntry(registered);
    const { connection, entry } = registered;
    if ('url' in entry && Boolean(connection) === Boolean(sessionEntry)) {
      return;
    }
    if (connection) {
      delete registered.connection;
      this.#stop(connection);
    }
    this.#start(registered, sessionEntry);
    this.#onChange();
  }

  /** Checks the exact destination before creating a URL session. */
  #urlSession(entry: McpUrlEntry, registered: RegisteredMcp): McpUrlEntry | undefined {
    const { name } = entry;
    const url = new URL(entry.url);
    const policy = urlAddressPolicy(url);
    if (!policy) {
      return entry;
    }
    if ('reason' in policy) {
      this.#logger.warn({ event: 'mcp_url_refused', mcp: name }, policy.reason);
      return;
    }
    const { host, port } = policy.address;
    const approvals = this.#containers?.allowedAddresses(name) ?? [];
    if (!approvals.some((item) => item.host === host && item.port === port)) {
      if (!registered.approvalNeeded) {
        registered.approvalNeeded = true;
        const address = `${host}:${port}`;
        this.#logger.warn(
          { event: 'mcp_approval_needed', mcp: name, address },
          `"${name}" needs an approval. Run: docker compose exec relay relay approve ${name} ${address}`,
        );
      }
      return;
    }
    delete registered.approvalNeeded;
    url.hostname = host;
    return { ...entry, url: url.href };
  }

  /** Maps an entry to a connection or reports why the Relay cannot run it. */
  #sessionEntry(registered: RegisteredMcp): McpSessionEntry | undefined {
    const { entry } = registered;
    if ('url' in entry) {
      return this.#urlSession(entry, registered);
    }
    const { name, args = [], env = {} } = entry;
    const context = { event: 'mcp_not_supported', mcp: name };
    if ('runtime' in entry && entry.runtime === 'host') {
      const { command } = entry;
      if ((command === 'npx' || command === 'uvx') && !isPinned(command, args)) {
        this.#logger.warn(context, 'Host MCPs need a fixed version, such as <package>@1.2.3.');
        return;
      }
      const runner = this.#runner?.connection;
      if (!runner) {
        this.#logger.warn(
          context,
          this.#runner?.paired
            ? 'The host runner is paired but not connected.'
            : 'The host runner is not paired. Run: docker compose exec relay relay runner pair',
        );
        return;
      }
      return { name, runner, launch: { mcp: name, command, args, env } };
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
  #start(registered: RegisteredMcp, sessionEntry: McpSessionEntry | undefined): void {
    if (!sessionEntry) {
      return;
    }
    const { name } = sessionEntry;
    const connection = new McpConnection(sessionEntry, {
      logger: this.#logger,
      startAfter: this.#stopping.get(name),
    });
    registered.connection = connection;
    connection.onChange(() => {
      if (!this.#closed && this.#entries.get(name)?.connection === connection) {
        this.#onChange();
      }
    });
  }

  mcps(): McpSummary[] {
    return [...this.#entries].map(
      ([name, { connection }]) =>
        connection?.summary() ?? { name, status: 'offline', protocolVersion: null, tools: [] },
    );
  }

  async callTool({ mcp, tool, arguments: args, signal, onProgress }: ToolCall): Promise<ToolResult> {
    const registered = this.#entries.get(mcp);
    if (!registered) {
      throw new CallError('mcp_not_found', `This Relay has no MCP named "${mcp}".`);
    }
    if (!registered.connection) {
      throw new CallError('mcp_unavailable', 'MCP connection is unavailable.');
    }
    return registered.connection.callTool(tool, args, { signal, onProgress });
  }

  /** Closes running and retired connections. */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([
      ...this.#stopping.values(),
      ...[...this.#entries.values()].map(({ connection }) => connection?.close()),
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
