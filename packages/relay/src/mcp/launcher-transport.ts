import {
  LAUNCHER_PATH,
  type Launch,
  launcherMessageSchema,
  launcherRequestSchema,
  MAX_MESSAGE_BYTES,
  parseMessage,
  sendMessage,
} from '@mcp-platform/shared';
import { WebSocket } from 'ws';
import { type StdioEvents, StdioTransport } from '../host-runner/stdio-transport.ts';
import { connectionClosed } from './mcp-errors.ts';

export interface LauncherTransportOptions {
  socketPath: string;
  launch: Launch;
  onLog: (line: string) => void;
}

/** A stdio MCP with a dedicated Unix WebSocket to the Launcher. */
export class LauncherTransport extends StdioTransport {
  constructor({ onLog, ...options }: LauncherTransportOptions) {
    super(
      (events) => openLauncherChannel(options, events),
      onLog,
      (message, started) => `The Launcher ${started ? 'stopped' : 'could not start'} the MCP: ${message}`,
    );
  }
}

/** Adapts one dedicated Launcher socket to a stdio channel. */
function openLauncherChannel({ socketPath, launch }: Omit<LauncherTransportOptions, 'onLog'>, events: StdioEvents) {
  const validated = launcherRequestSchema.safeParse({ type: 'start', launch });
  if (!validated.success) {
    throw new Error('The MCP launch settings are invalid.', { cause: validated.error });
  }
  const socket = new WebSocket(`ws+unix://${socketPath}:${LAUNCHER_PATH}`, { maxPayload: MAX_MESSAGE_BYTES });
  let error: Error | undefined;
  let started = false;
  socket.once('open', () => {
    try {
      sendMessage(socket, validated.data);
    } catch (cause) {
      error = connectionClosed('Could not send the start request to the Launcher.', cause);
      socket.terminate();
    }
  });
  socket.on('message', (data) => {
    let message: ReturnType<typeof launcherMessageSchema.parse>;
    try {
      message = parseMessage(launcherMessageSchema, data);
    } catch (cause) {
      error = connectionClosed('The Launcher sent an invalid message.', cause);
      socket.terminate();
      return;
    }
    if (message.type === 'done') {
      error = connectionClosed('The Launcher returned a response for a different operation.');
      socket.terminate();
      return;
    }
    started ||= message.type === 'started';
    try {
      events.receive(message);
    } finally {
      if (message.type === 'exited' || message.type === 'failed') {
        socket.terminate();
      }
    }
  });
  socket.on('error', (cause: NodeJS.ErrnoException) => {
    const missing = !started && (cause.code === 'ENOENT' || cause.code === 'ECONNREFUSED');
    error ??= connectionClosed(missing ? 'The Launcher is not running.' : 'The Launcher connection failed.', cause);
    socket.terminate();
  });
  socket.once('close', (code) =>
    events.finish(error ?? connectionClosed(`The Launcher connection closed with code ${code}.`)),
  );
  return {
    input: (line: string) => {
      if (socket.readyState !== WebSocket.OPEN) {
        throw connectionClosed('The Launcher connection is not open.');
      }
      sendMessage(socket, { type: 'input', line });
    },
    close: () => socket.close(),
  };
}
