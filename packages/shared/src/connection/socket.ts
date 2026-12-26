import type { RawData, WebSocket } from 'ws';
import type { z } from 'zod';
import { HEARTBEAT_INTERVAL_MS, MAX_MESSAGE_BYTES } from './connection-constants.ts';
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

export function parseMessage<T>(schema: z.ZodType<T>, data: RawData): T {
  return schema.parse(JSON.parse(data.toString()));
}

/** Waits for one message. It fails if the connection closes or the time is over. */
export function receiveMessage<T>(socket: WebSocket, schema: z.ZodType<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(() => reject(connectionErrors.messageTimedOut(timeoutMs))), timeoutMs);
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      socket.off('message', onMessage).off('close', onClose);
      settle();
    };
    const onMessage = (data: RawData): void =>
      finish(() => {
        try {
          resolve(parseMessage(schema, data));
        } catch (cause) {
          reject(connectionErrors.invalidMessage(cause));
        }
      });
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
