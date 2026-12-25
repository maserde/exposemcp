import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import {
  LAUNCHER_PATH,
  type LauncherRequest,
  launcherRequestSchema,
  MAX_MESSAGE_BYTES,
  parseMessage,
} from '@mcp-platform/shared';
import { type WebSocket, WebSocketServer } from 'ws';

/** Runs a real Launcher socket with a short path and test-owned cleanup. */
export async function startFakeLauncher(
  t: TestContext,
  handler: (request: LauncherRequest, socket: WebSocket) => void,
): Promise<string> {
  const directory = await mkdtemp('/tmp/mcp-');
  const path = join(directory, 'launcher.sock');
  const http = createServer();
  const ws = new WebSocketServer({ server: http, path: LAUNCHER_PATH, maxPayload: MAX_MESSAGE_BYTES });
  t.after(async () => {
    try {
      for (const client of ws.clients) {
        client.terminate();
      }
      await Promise.all([
        new Promise<void>((resolve) => ws.close(() => resolve())),
        new Promise<void>((resolve) => http.close(() => resolve())),
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  ws.on('connection', (socket) => {
    socket.on('message', (data) => handler(parseMessage(launcherRequestSchema, data), socket));
  });
  const listening = once(http, 'listening');
  http.listen(path);
  await listening;
  return path;
}
