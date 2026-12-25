import { chmod, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import {
  type LauncherMessage,
  type LauncherRequest,
  launcherRequestSchema,
  MAX_MESSAGE_BYTES,
  parseMessage,
  sendMessage,
} from '@mcp-platform/shared';
import type { Logger } from 'pino';
import { type WebSocket, WebSocketServer } from 'ws';
import type { McpRunner } from './mcp-runner.ts';

export interface LauncherServerOptions {
  socketPath: string;
  runner: Pick<McpRunner, 'run' | 'keepCaches'>;
  logger: Logger;
}

/** Listens only on a Unix socket that the Relay shares, so there is no network port (BE-32). */
export async function startLauncherServer({ socketPath, runner, logger }: LauncherServerOptions) {
  const server = createServer();
  const sockets = new WebSocketServer({ server, maxPayload: MAX_MESSAGE_BYTES });
  sockets.on('connection', (socket) => accept(socket, runner, logger));
  // A crash can leave the old socket file behind.
  await rm(socketPath, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  // The Relay runs as another user. Only the two containers can see the folder of this socket.
  await chmod(socketPath, 0o666);
  return {
    close: async () => {
      for (const socket of sockets.clients) {
        socket.terminate();
      }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function accept(socket: WebSocket, runner: LauncherServerOptions['runner'], logger: Logger): void {
  const closed = new AbortController();
  let write: ((line: string) => void) | undefined;
  let used = false;
  const send = (message: LauncherMessage) => {
    if (socket.readyState === socket.OPEN) {
      sendMessage(socket, message);
    }
  };
  /** The message can contain secrets, so only its problem is logged. */
  const refuse = (error: unknown) => {
    logger.warn({ event: 'launch_refused', error }, 'Refused a message of the Relay');
    send({ type: 'failed', message: 'The Launcher refused this message, because it is not allowed.' });
    socket.close();
  };
  socket.on('error', (error) => logger.warn({ event: 'relay_connection_error', error }, 'A Relay connection failed'));
  socket.once('close', () => closed.abort(new Error('The Relay closed the connection.')));
  socket.on('message', (data) => {
    let request: LauncherRequest;
    try {
      request = parseMessage(launcherRequestSchema, data);
    } catch (error) {
      return refuse(error);
    }
    if (request.type === 'input' && write) {
      return write(request.line);
    }
    if (request.type === 'input' || used) {
      return refuse(new Error(`The message "${request.type}" is not allowed now.`));
    }
    used = true;
    void handle(request)
      .then(
        (answer) => send(answer),
        (error: unknown) => {
          if (!closed.signal.aborted) {
            logger.error({ event: 'launch_failed', error }, 'Could not run an MCP, or it was stopped');
            send({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
          }
        },
      )
      .finally(() => socket.close());
  });

  async function handle(request: Exclude<LauncherRequest, { type: 'input' }>): Promise<LauncherMessage> {
    if (request.type === 'keep') {
      await runner.keepCaches(request.mcps);
      return { type: 'done' };
    }
    const { mcp, source, allow } = request.launch;
    const program = source.type === 'image' ? source.image : source.command;
    logger.info({ event: 'mcp_starting', mcp, program, allow }, 'Starting an MCP');
    const listener = {
      onStarted: (writeLine: (line: string) => void) => {
        write = writeLine;
        logger.info({ event: 'mcp_started', mcp }, 'Started an MCP');
        send({ type: 'started' });
      },
      onOutput: (line: string) => send({ type: 'output', line }),
      onLog: (line: string) => send({ type: 'log', line }),
    };
    try {
      const exitCode = await runner.run(request.launch, listener, closed.signal);
      logger.warn({ event: 'mcp_exited', mcp, exitCode }, 'An MCP ended by itself');
      return { type: 'exited', exitCode };
    } finally {
      write = undefined;
      logger.info({ event: 'mcp_stopped', mcp }, 'The containers of an MCP are removed');
    }
  }
}
