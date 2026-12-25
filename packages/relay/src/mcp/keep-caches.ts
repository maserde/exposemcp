import { LAUNCHER_PATH, launcherMessageSchema, receiveMessage, sendMessage } from '@mcp-platform/shared';
import { WebSocket } from 'ws';

const TIMEOUT_MS = 60_000;

/** Asks the Launcher to delete the package caches of all MCPs that are not in the list (BE-36). */
export async function keepCaches(socketPath: string, mcps: string[]): Promise<void> {
  const socket = new WebSocket(`ws+unix://${socketPath}:${LAUNCHER_PATH}`);
  try {
    await new Promise((resolve, reject) => socket.once('open', resolve).on('error', reject));
    const answer = receiveMessage(socket, launcherMessageSchema, TIMEOUT_MS);
    sendMessage(socket, { type: 'keep', mcps });
    const message = await answer;
    if (message.type !== 'done') {
      throw new Error(message.type === 'failed' ? message.message : `Unexpected answer "${message.type}".`);
    }
  } finally {
    socket.close();
  }
}
