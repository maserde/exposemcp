import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import {
  authenticateToServer,
  createKeyPair,
  keyThumbprint,
  PersistentConnection,
  parseMessage,
  RUNNER_CONNECTION_PATH,
  RUNNER_LINK,
  RUNNER_PAIRING_PATH,
  type RunnerMessage,
  type RunnerRequest,
  runnerPairedSchema,
  runnerRequestSchema,
  sendMessage,
} from '@mcp-platform/shared';
import pino from 'pino';
import type { WebSocket } from 'ws';

/** Pairs with a test Relay and keeps an authenticated connection, including across reconnects. */
export async function startFakeRunner(
  t: TestContext,
  url: string,
  token: string,
  onRequest: (message: RunnerRequest, socket: WebSocket) => void = () => {},
) {
  const keyPair = await createKeyPair();
  const response = await fetch(new URL(RUNNER_PAIRING_PATH, url), {
    method: 'POST',
    body: JSON.stringify({ token, publicKey: keyPair.publicKey }),
  });
  assert.equal(response.status, 200);
  const { runnerId, relayPublicKey } = runnerPairedSchema.parse(await response.json());
  assert.ok(token.endsWith(`.${await keyThumbprint(relayPublicKey)}`));
  const connectionUrl = new URL(RUNNER_CONNECTION_PATH, url);
  connectionUrl.protocol = 'ws:';
  const ready = Promise.withResolvers<void>();
  const connection = new PersistentConnection({
    url: connectionUrl.href,
    peer: 'relay',
    logger: pino({ level: 'silent' }),
    maxRetryMs: 100,
    authenticate: async (socket) => {
      await authenticateToServer(socket, RUNNER_LINK, {
        id: runnerId,
        keyPair,
        serverKey: () => relayPublicKey,
        listen: () => socket.on('message', (data) => onRequest(parseMessage(runnerRequestSchema, data), socket)),
      });
    },
    onReady: () => ready.resolve(),
  });
  t.after(() => connection.close());
  connection.start();
  await ready.promise;
  return {
    connection,
    connectionUrl,
    identity: { id: runnerId, keyPair, serverKey: () => relayPublicKey },
    send(message: RunnerMessage) {
      const { socket } = connection;
      assert.ok(socket);
      sendMessage(socket, message);
    },
  };
}
