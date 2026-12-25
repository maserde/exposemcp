import {
  CLOSE_CODES,
  type HostLaunch,
  parseMessage,
  type RunnerMessage,
  runnerRequestSchema,
  sendMessage,
} from '@mcp-platform/shared';
import type { Logger } from 'pino';
import type { RawData, WebSocket } from 'ws';
import { type ProcessSettings, runHostProcess } from './host-process.ts';

const MAX_RUNS = 50;
const MAX_SOCKET_BUFFER_BYTES = 64 * 1024 * 1024;

export interface HostRunsOptions {
  /** Checks the approval and returns how to start the program. It throws when the launch is not approved. */
  prepare: (launch: HostLaunch) => Promise<ProcessSettings>;
  run?: typeof runHostProcess;
  logger: Logger;
}

interface Connection {
  socket: WebSocket;
  runs: Map<string, Run>;
  disconnect: () => void;
}

interface Run {
  launch: HostLaunch;
  stop: AbortController;
  done: Promise<void>;
  write?: (line: string) => void;
}

/** Routes Relay messages to approved host processes on the socket that started them. */
export class HostRuns {
  readonly #options: HostRunsOptions;
  readonly #connections = new Map<WebSocket, Connection>();
  readonly #runs = new Set<Run>();
  readonly #lastByMcp = new Map<string, Run>();
  #closed = false;

  constructor(options: HostRunsOptions) {
    this.#options = options;
  }

  /** Handles all messages of one authenticated connection. All its runs stop when the socket closes. */
  attach(socket: WebSocket): void {
    if (this.#connections.has(socket) || socket.readyState !== socket.OPEN) {
      return;
    }
    if (this.#closed) {
      socket.close();
      return;
    }
    const receive = (data: RawData) => this.#receive(connection, data);
    const disconnect = () => {
      socket.off('message', receive).off('close', disconnect);
      this.#connections.delete(socket);
      for (const run of connection.runs.values()) {
        run.stop.abort();
      }
    };
    const connection: Connection = { socket, runs: new Map(), disconnect };
    this.#connections.set(socket, connection);
    socket.on('message', receive).once('close', disconnect);
  }

  /** Stops the runs of one MCP and tells the Relay to start it again. */
  approvalChanged(mcp: string): void {
    for (const run of this.#runs) {
      if (run.launch.mcp === mcp) {
        run.stop.abort();
      }
    }
    for (const connection of this.#connections.values()) {
      this.#send(connection, { type: 'approval_changed', mcp });
    }
  }

  /** Stops accepting requests, and waits for every outstanding run to finish. */
  async close(): Promise<void> {
    this.#closed = true;
    for (const connection of this.#connections.values()) {
      connection.disconnect();
      connection.socket.close();
    }
    await Promise.all([...this.#runs].map(({ done }) => done));
  }

  /** Validates the request before reading its ID or touching a run. */
  #receive(connection: Connection, data: RawData): void {
    let request: ReturnType<typeof runnerRequestSchema.parse>;
    try {
      request = parseMessage(runnerRequestSchema, data);
    } catch {
      this.#protocolError(connection, 'invalid message');
      return;
    }
    const { id } = request;
    const existing = connection.runs.get(id);
    if (request.type === 'stop') {
      existing?.stop.abort();
      return;
    }
    if (request.type === 'input') {
      if (existing && !existing.stop.signal.aborted) {
        existing.write?.(request.line);
      }
      return;
    }
    if (existing) {
      this.#protocolError(connection, 'duplicate run ID');
      return;
    }
    const { launch } = request;
    if (this.#runs.size >= MAX_RUNS) {
      this.#options.logger.warn(
        { event: 'host_run_failed', mcp: launch.mcp, stage: 'capacity' },
        'Too many host MCP runs',
      );
      this.#send(connection, { type: 'failed', id, message: 'The host runner has reached its limit of 50 runs.' });
      return;
    }
    const previous = this.#lastByMcp.get(launch.mcp);
    const run: Run = { launch, stop: new AbortController(), done: Promise.resolve() };
    connection.runs.set(id, run);
    this.#runs.add(run);
    this.#lastByMcp.set(launch.mcp, run);
    run.done = this.#execute(connection, id, run, previous?.done);
  }

  /** Waits for the previous run of this MCP, then prepares and starts only while still connected. */
  async #execute(connection: Connection, id: string, run: Run, previous?: Promise<void>): Promise<void> {
    const { prepare, run: start = runHostProcess, logger } = this.#options;
    const {
      launch,
      stop: { signal },
    } = run;
    const { mcp } = launch;
    let stage = 'prepare';
    let terminal: RunnerMessage = { type: 'exited', id, exitCode: 0 };
    try {
      await previous;
      if (!signal.aborted && connection.socket.readyState === connection.socket.OPEN) {
        const settings = await prepare(launch);
        if (!signal.aborted && connection.socket.readyState === connection.socket.OPEN) {
          stage = 'process';
          const exitCode = await start(
            settings,
            {
              onStarted: (write) => {
                if (!signal.aborted) {
                  run.write = write;
                  logger.info({ event: 'host_run_started', mcp }, 'Started a host MCP');
                  this.#send(connection, { type: 'started', id });
                }
              },
              onOutput: (line) => this.#send(connection, { type: 'output', id, line }),
              onLog: (line) => this.#send(connection, { type: 'log', id, line }),
            },
            signal,
          );
          terminal = { type: 'exited', id, exitCode };
        }
      }
    } catch (error) {
      if (!signal.aborted || stage === 'process') {
        const message = error instanceof Error ? error.message : 'Could not run the host MCP.';
        const cause = error instanceof Error ? error.cause : undefined;
        const { code, syscall } = cause instanceof Error ? (cause as NodeJS.ErrnoException) : {};
        logger.error(
          {
            event: 'host_run_failed',
            mcp,
            stage,
            errorMessage: launchErrorMessage(message, launch),
            causeCode: code,
            causeSyscall: syscall,
          },
          'Could not run a host MCP',
        );
        terminal = { type: 'failed', id, message };
      }
    } finally {
      connection.runs.delete(id);
      this.#runs.delete(run);
      if (this.#lastByMcp.get(mcp) === run) {
        this.#lastByMcp.delete(mcp);
      }
    }
    if (terminal.type === 'exited') {
      logger.info({ event: 'host_run_ended', mcp, exitCode: terminal.exitCode }, 'Ended a host MCP run');
    }
    this.#send(connection, terminal);
  }

  /** Closes the connection immediately for local purposes, without waiting for the close handshake. */
  #protocolError(connection: Connection, reason: string): void {
    connection.disconnect();
    connection.socket.close(CLOSE_CODES.protocolError, reason);
  }

  /** Forwards messages only to their live socket and stops it if sending stops making progress. */
  #send(connection: Connection, message: RunnerMessage): void {
    const { socket } = connection;
    if (this.#connections.get(socket) !== connection || socket.readyState !== socket.OPEN) {
      return;
    }
    try {
      if (socket.bufferedAmount >= MAX_SOCKET_BUFFER_BYTES) {
        throw new Error('The Relay is not reading host runner messages.');
      }
      sendMessage(socket, message);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown send failure.';
      this.#options.logger.warn(
        { event: 'host_run_send_failed', errorMessage },
        'Could not send a host runner message',
      );
      connection.disconnect();
      socket.terminate();
    }
  }
}

/** Keeps configured values out of error messages written to the log. */
function launchErrorMessage(message: string, launch: HostLaunch): string {
  const values = [...new Set([...launch.args, ...Object.values(launch.env)])].filter((value) => value.length > 0);
  values.sort((a, b) => b.length - a.length);
  return values.reduce((text, value) => text.replaceAll(value, '[redacted]'), message);
}
