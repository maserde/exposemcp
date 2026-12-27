import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { type TestContext, test } from 'node:test';
import {
  challengeSchema,
  createKeyPair,
  createNonce,
  HUB_IDENTITY,
  type PublicKey,
  signProof,
} from '@exposemcp/shared';
import pino from 'pino';
import { WebSocket } from 'ws';
import { RelayConnections } from './relay-connections.ts';

interface ClaimedSocket {
  socket: WebSocket;
  accepted: Promise<void>;
  publicKey: PublicKey;
}

/** Starts a handshake on a socket whose frames and close calls the test can observe. */
async function claim(
  t: TestContext,
  connections: RelayConnections,
  relayId: string,
  onClose: (code: number, reason: string) => void,
): Promise<ClaimedSocket> {
  const frames: string[] = [];
  const wire = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN as number,
    OPEN: WebSocket.OPEN,
    CLOSING: WebSocket.CLOSING,
    /** Captures a frame instead of writing it to a network socket. */
    send(data: string): void {
      frames.push(data);
    },
    /** Records the close and runs the socket cleanup listeners. */
    close(code: number, reason: string): void {
      onClose(code, reason);
      this.readyState = WebSocket.CLOSED;
      wire.emit('close', code, Buffer.from(reason));
    },
  });
  t.after(() => {
    if (wire.readyState !== WebSocket.CLOSED) {
      wire.emit('close');
    }
  });
  const socket = wire as unknown as WebSocket;
  const accepted = connections.accept(socket);
  const { nonce: hubNonce, protocolVersion } = challengeSchema.parse(JSON.parse(frames[0]!));
  const relayNonce = createNonce();
  const keyPair = await createKeyPair();
  const proof = await signProof(keyPair, {
    issuer: relayId,
    audience: HUB_IDENTITY,
    purpose: 'relay_connect',
    hubNonce,
    relayNonce,
  });
  socket.emit('message', JSON.stringify({ type: 'authenticate', protocolVersion, relayId, nonce: relayNonce, proof }));
  return { socket, accepted, publicKey: keyPair.publicKey };
}

test('Hub rotation closes each claimed socket once and rejects open calls', async (t: TestContext): Promise<void> => {
  const keyPair = await createKeyPair();
  const pending = Promise.withResolvers<PublicKey | null>();
  const calls = Promise.withResolvers<PublicKey>();
  let lookups = 0;
  const connections = new RelayConnections({
    identity: () => ({ keyPair, keyChanges: [] }),
    findPublicKey: async (): Promise<PublicKey | null> => (++lookups === 1 ? calls.promise : pending.promise),
    logger: pino({ level: 'silent' }),
  });
  const closed: [string, number, string][] = [];
  const online = await claim(t, connections, 'rly_a', (code, reason) => {
    closed.push(['online', code, reason]);
  });
  // The first handshake must verify the same public key it was signed with.
  calls.resolve(online.publicKey);
  await online.accepted;
  online.socket.emit('message', JSON.stringify({ type: 'mcps', mcps: [] }));
  assert.equal(connections.isOnline('rly_a'), true);

  const other = await claim(t, connections, 'rly_b', (code, reason) => {
    closed.push(['other', code, reason]);
  });
  const same = await claim(t, connections, 'rly_a', (code, reason) => {
    closed.push(['same', code, reason]);
  });
  assert.equal(lookups, 3);
  const rejected = assert.rejects(
    connections.callTool({
      requestId: 'request',
      relayId: 'rly_a',
      mcp: 'files',
      tool: 'read',
      arguments: {},
      signal: new AbortController().signal,
      onProgress: () => {},
    }),
    { code: 'connection_lost' },
  );

  connections.disconnectAll();
  pending.resolve(null);
  await Promise.all([rejected, other.accepted, same.accepted]);
  assert.equal(connections.isOnline('rly_a'), false);
  assert.deepEqual(closed.toSorted(), [
    ['online', 4003, 'unpaired'],
    ['other', 4003, 'unpaired'],
    ['same', 4003, 'unpaired'],
  ]);
});
