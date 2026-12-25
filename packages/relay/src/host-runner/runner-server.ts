import { once } from 'node:events';
import { createServer } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import {
  authenticateClient,
  CLOSE_CODES,
  MAX_MESSAGE_BYTES,
  RUNNER_CONNECTION_PATH,
  RUNNER_LINK,
} from '@mcp-platform/shared';
import type { Logger } from 'pino';
import { type WebSocket, WebSocketServer } from 'ws';
import { handlePairingRequest } from './pairing-request.ts';
import { readRunnerFile } from './pairing-store.ts';
import { RunnerConnection } from './runner-connection.ts';

type PairedRunner = NonNullable<NonNullable<Awaited<ReturnType<typeof readRunnerFile>>>['runner']>;

interface RunnerServerOptions {
  file: string;
  port: number;
  logger: Logger;
  onChange: () => void;
  onApproval: (mcp: string) => void;
}

/** Serves the local pairing and runner connection endpoints. */
export class RunnerServer {
  readonly #options: RunnerServerOptions;
  readonly #wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  readonly #server = createServer({ requestTimeout: 10_000, headersTimeout: 10_000 });
  #paired: PairedRunner | null = null;
  #current?: { runner: PairedRunner; connection: RunnerConnection };
  #read = 0;
  #closed = false;

  constructor(options: RunnerServerOptions) {
    this.#options = options;
    const { file, logger } = options;
    this.#server.on('request', (request, response) => {
      void handlePairingRequest(request, response, file, logger, () => this.reload());
    });
    this.#server.on('upgrade', (request, socket, head) => {
      const rejection =
        request.url !== RUNNER_CONNECTION_PATH
          ? '404 Not Found'
          : request.headers.origin !== undefined
            ? '403 Forbidden'
            : null;
      if (rejection) {
        socket.end(`HTTP/1.1 ${rejection}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        return;
      }
      this.#wss.handleUpgrade(request, socket, head, (ws) => void this.#authenticate(ws));
    });
  }

  get paired(): boolean {
    return this.#paired !== null;
  }

  get connection(): RunnerConnection | undefined {
    return this.#current?.connection;
  }

  /** Loads pairing state and listens on the configured container port. */
  async start(): Promise<number> {
    await this.reload();
    const ready = once(this.#server, 'listening');
    this.#server.listen(this.#options.port, '0.0.0.0');
    await ready;
    const address = this.#server.address();
    if (!address || typeof address === 'string') {
      throw new Error('The host runner server has no TCP address.');
    }
    this.#options.logger.info(
      { event: 'runner_listening', port: address.port },
      'The host runner endpoint is listening',
    );
    return address.port;
  }

  /** Applies a pairing file change and revokes a connection that no longer matches. */
  async reload(): Promise<void> {
    const read = ++this.#read;
    let runner: PairedRunner | null = null;
    try {
      runner = (await readRunnerFile(this.#options.file))?.runner ?? null;
    } catch (error) {
      this.#options.logger.error({ event: 'runner_file_failed', error }, 'Could not read the host runner pairing file');
    }
    if (!this.#closed && read === this.#read) {
      this.#applyPairing(runner);
    }
  }

  /** Releases listening and upgraded sockets, including incomplete handshakes. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#current = undefined;
    for (const socket of this.#wss.clients) {
      socket.terminate();
    }
    await Promise.all([
      new Promise<void>((resolve) => this.#server.close(() => resolve())),
      new Promise<void>((resolve) => this.#wss.close(() => resolve())),
    ]);
  }

  /** Starts serving messages only after the client proves its currently paired identity. */
  async #authenticate(socket: WebSocket): Promise<void> {
    const { file, logger, onChange, onApproval } = this.#options;
    socket.on('error', (error: NodeJS.ErrnoException) => {
      logger.warn({ event: 'runner_socket_error', code: error.code }, 'The host runner socket had an error');
    });
    try {
      const saved = await readRunnerFile(file);
      if (!saved?.runner || this.#closed || socket.readyState !== socket.OPEN) {
        throw new Error('The host runner is not paired or the connection has closed.');
      }
      const runner = saved.runner;
      const { confirm } = await authenticateClient(socket, RUNNER_LINK, {
        onClaimedId: () => {},
        findPublicKey: async (id) => (id === runner.id ? runner.publicKey : null),
        identity: () => ({ keyPair: saved.keyPair, keyChanges: [] }),
      });
      const latest = await readRunnerFile(file);
      if (
        this.#closed ||
        socket.readyState !== socket.OPEN ||
        !latest ||
        !isDeepStrictEqual(saved.keyPair, latest.keyPair) ||
        !isDeepStrictEqual(runner, latest.runner)
      ) {
        throw new Error('The host runner pairing changed during authentication.');
      }
      const connection = new RunnerConnection(socket, logger, onApproval, () => {
        if (this.#current?.connection === connection) {
          this.#current = undefined;
          logger.info({ event: 'runner_disconnected', runnerId: runner.id }, 'The host runner disconnected');
          onChange();
        }
      });
      confirm();
      const previous = this.#current;
      this.#paired = runner;
      this.#current = { runner, connection };
      previous?.connection.close(CLOSE_CODES.replaced, 'replaced by a new connection');
      logger.info({ event: 'runner_connected', runnerId: runner.id }, 'The host runner connected');
      onChange();
    } catch (error) {
      logger.warn(
        { event: 'runner_connection_refused', error: authenticationErrorForLog(error) },
        'Could not authenticate the host runner',
      );
      socket.close(CLOSE_CODES.refused, 'refused');
    }
  }

  /** Reports pairing changes without restarting MCPs for a token-only edit. */
  #applyPairing(runner: PairedRunner | null): void {
    if (isDeepStrictEqual(this.#paired, runner)) {
      return;
    }
    this.#paired = runner;
    const current = this.#current;
    if (current && !isDeepStrictEqual(current.runner, runner)) {
      this.#current = undefined;
      current.connection.close(CLOSE_CODES.unpaired, 'pairing changed');
    }
    this.#options.onChange();
  }
}

/** Keeps peer-controlled proof data, JSON fragments and close reasons out of the error serializer. */
function authenticationErrorForLog(error: unknown): unknown {
  if (!(error instanceof Error)) {
    return new Error('Unknown authentication failure.');
  }
  const closed = /^The connection closed with code \d+/.exec(error.message);
  if (closed) {
    return { type: error.name, message: closed[0] };
  }
  if (error.message === 'Received a message that is not valid' || 'payload' in error) {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    return { type: error.name, message: error.message, code };
  }
  return error;
}
