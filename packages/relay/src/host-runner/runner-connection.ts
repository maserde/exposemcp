import { randomUUID } from 'node:crypto';
import {
  CLOSE_CODES,
  type HostLaunch,
  parseMessage,
  type RunnerMessage,
  type RunnerRequest,
  runnerMessageSchema,
  runnerRequestSchema,
  sendMessage,
  startHeartbeat,
} from '@mcp-platform/shared';
import type { Logger } from 'pino';
import type { RawData, WebSocket } from 'ws';
import { ZodError } from 'zod';
import { connectionClosed } from '../mcp/mcp-errors.ts';

const STOP_TIMEOUT_MS = 10_000;
type RunMessage = Exclude<RunnerMessage, { type: 'approval_changed' }>;

interface Run {
  receive(message: RunMessage): void;
  finish(error?: Error): void;
}

/** One authenticated runner connection, with each MCP run routed only to its own transport. */
export class RunnerConnection {
  readonly #socket: WebSocket;
  readonly #onClose: () => void;
  readonly #runs = new Map<string, Run>();
  #closed = false;

  constructor(socket: WebSocket, logger: Logger, onApproval: (mcp: string) => void, onClose: () => void) {
    this.#socket = socket;
    this.#onClose = onClose;
    startHeartbeat(socket);
    socket.on('message', (data) => this.#receive(data, logger, onApproval));
    socket.once('close', (code) => this.#end(connectionClosed(`The host runner connection closed with code ${code}.`)));
  }

  /** Starts a run and returns its stdin and stop operations. */
  startRun(
    launch: HostLaunch,
    receive: Run['receive'],
    finish: Run['finish'],
  ): { input(line: string): void; close(): void } {
    const id = randomUUID();
    const request = runnerRequestSchema.safeParse({ type: 'start', id, launch });
    if (!request.success) {
      throw new Error('The host MCP launch settings are invalid.', { cause: request.error });
    }
    let timer: NodeJS.Timeout | undefined;
    const run: Run = {
      receive,
      finish: (error) => {
        clearTimeout(timer);
        this.#runs.delete(id);
        finish(error);
      },
    };
    this.#runs.set(id, run);
    try {
      this.#send(request.data);
    } catch (cause) {
      this.#runs.delete(id);
      throw connectionClosed('Could not start the host MCP.', cause);
    }
    return {
      input: (line) => this.#send({ type: 'input', id, line }),
      close: () => {
        if (!this.#runs.has(id) || timer) {
          return;
        }
        try {
          this.#send({ type: 'stop', id });
          timer = setTimeout(() => run.finish(), STOP_TIMEOUT_MS);
        } catch (cause) {
          run.finish(connectionClosed('Could not stop the host MCP.', cause));
        }
      },
    };
  }

  /** Ends local runs immediately and tells the old runner why it was disconnected. */
  close(code: number, reason: string): void {
    this.#end(connectionClosed(`The host runner connection closed: ${reason}.`));
    this.#socket.close(code, reason);
  }

  /** Validates once, then ignores messages for runs that are no longer known. */
  #receive(data: RawData, logger: Logger, onApproval: (mcp: string) => void): void {
    if (this.#closed) {
      return;
    }
    let message: RunnerMessage;
    try {
      message = parseMessage(runnerMessageSchema, data);
    } catch (error) {
      logger.warn(
        {
          event: 'runner_invalid_message',
          errorType: error instanceof Error ? error.name : 'unknown',
          ...(error instanceof ZodError && { issues: error.issues.map(({ path, code }) => ({ path, code })) }),
        },
        'The host runner sent an invalid message',
      );
      this.close(CLOSE_CODES.protocolError, 'invalid message');
      return;
    }
    if (message.type === 'approval_changed') {
      onApproval(message.mcp);
      return;
    }
    const run = this.#runs.get(message.id);
    if (!run) {
      return;
    }
    if (message.type === 'failed' || message.type === 'exited') {
      this.#runs.delete(message.id);
      try {
        run.receive(message);
      } finally {
        run.finish();
      }
      return;
    }
    run.receive(message);
  }

  /** Forwards requests only while the authenticated socket is open. */
  #send(request: RunnerRequest): void {
    if (this.#closed || this.#socket.readyState !== this.#socket.OPEN) {
      throw connectionClosed('The host runner connection is not open.');
    }
    sendMessage(this.#socket, request);
  }

  /** Releases every active run after the runner disconnects. */
  #end(error: Error): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    for (const run of this.#runs.values()) {
      run.finish(error);
    }
    this.#onClose();
  }
}
