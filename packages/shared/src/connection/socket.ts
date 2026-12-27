import type { RawData, WebSocket } from 'ws';
import { z } from 'zod';
import {
  HEARTBEAT_INTERVAL_MS,
  MAX_LOG_SCHEMA_ISSUES,
  MAX_LOG_SCHEMA_PATH_CHARS,
  MAX_MESSAGE_BYTES,
} from './connection-constants.ts';
import { connectionErrors } from './connection-errors.ts';

/** Sends a message, or throws if it is too large. Both sides use the same limit. */
export function sendMessage(socket: WebSocket, message: object): void {
  const text = JSON.stringify(message);
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_MESSAGE_BYTES) {
    throw connectionErrors.messageTooLarge(bytes);
  }
  socket.send(text);
}

/** Parses a WebSocket message as JSON and rejects data that does not match the supplied schema. */
export function parseMessage<T>(schema: z.ZodType<T>, data: RawData): T {
  return schema.parse(JSON.parse(data.toString()));
}

interface SafeMessageIssue {
  path: (string | number)[];
  code: string;
}

/** Bounds a schema path without including received values, messages or symbol descriptions. */
function boundedIssuePath(path: readonly PropertyKey[]): SafeMessageIssue['path'] {
  let remaining = MAX_LOG_SCHEMA_PATH_CHARS;
  const bounded: SafeMessageIssue['path'] = [];
  for (const segment of path) {
    if (remaining <= 0) {
      break;
    }
    const text = typeof segment === 'symbol' ? '*' : String(segment);
    bounded.push(typeof segment === 'number' && text.length <= remaining ? segment : text.slice(0, remaining));
    remaining -= text.length + 1;
  }
  return bounded;
}

/** Returns bounded schema paths and codes only, never messages or received values. */
export function safeMessageIssues(error: unknown): SafeMessageIssue[] | undefined {
  return error instanceof z.ZodError
    ? error.issues.slice(0, MAX_LOG_SCHEMA_ISSUES).map(({ path, code }) => ({ path: boundedIssuePath(path), code }))
    : undefined;
}

/** Waits for one message. It fails if the connection closes or the time is over. */
export function receiveMessage<T>(socket: WebSocket, schema: z.ZodType<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(() => reject(connectionErrors.messageTimedOut(timeoutMs))), timeoutMs);
    /** Detaches the one-message listeners and clears the timeout before settling the receive operation. */
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      socket.off('message', onMessage).off('close', onClose);
      settle();
    };
    /** Resolves the receive operation with a valid message or rejects it with a protocol error. */
    const onMessage = (data: RawData): void =>
      finish(() => {
        try {
          resolve(parseMessage(schema, data));
        } catch (cause) {
          reject(connectionErrors.invalidMessage(cause));
        }
      });
    /** Rejects the pending receive when the socket closes before the expected message. */
    const onClose = (code: number, reason: Buffer): void =>
      finish(() => reject(connectionErrors.closedBeforeMessage(code, reason.toString())));
    socket.on('message', onMessage).on('close', onClose);
  });
}

/** Keeps the connection open through Cloudflare, and ends it when the other side no longer answers. */
export function startHeartbeat(socket: WebSocket, intervalMs: number = HEARTBEAT_INTERVAL_MS): void {
  let alive = true;
  socket.on('pong', () => (alive = true));
  const timer = setInterval(() => {
    if (!alive) {
      return socket.terminate();
    }
    alive = false;
    socket.ping();
  }, intervalMs);
  socket.once('close', () => clearInterval(timer));
}
