import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { type TestContext, test } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createKeyPair } from '../identity/key-pair.ts';
import { authenticateClient, authenticateToServer, HUB_LINK, type Link, RUNNER_LINK } from './authenticate.ts';

async function connect(t: TestContext) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const [accepted] = (await once(server, 'connection')) as [WebSocket];
  t.after(() => {
    client.terminate();
    server.close();
  });
  return { client, accepted };
}

const [clientKey, serverKey, otherKey] = [await createKeyPair(), await createKeyPair(), await createKeyPair()];

/** Runs both sides, and returns the error of the side that failed first, or null. */
async function handshake(
  t: TestContext,
  { clientLink = RUNNER_LINK, serverLink = RUNNER_LINK, known = clientKey, expected = serverKey } = {} as {
    clientLink?: Link;
    serverLink?: Link;
    known?: typeof clientKey | null;
    expected?: typeof clientKey;
  },
): Promise<string | null> {
  const { client, accepted } = await connect(t);
  const serverSide = authenticateClient(accepted, serverLink, {
    onClaimedId: () => {},
    findPublicKey: async () => known?.publicKey ?? null,
    identity: () => ({ keyPair: serverKey, keyChanges: [] }),
  }).then(({ confirm }) => confirm());
  const clientSide = authenticateToServer(client, clientLink, {
    id: 'run_1',
    keyPair: clientKey,
    serverKey: () => expected.publicKey,
  });
  clientSide.catch(() => {});
  try {
    await serverSide;
    await clientSide;
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

test('both sides accept each other only with the right keys', async (t) => {
  assert.equal(await handshake(t), null);
  assert.match((await handshake(t, { known: null })) ?? '', /The host runner is not paired/);
  assert.match((await handshake(t, { known: otherKey })) ?? '', /signature verification failed/);
  assert.match((await handshake(t, { expected: otherKey })) ?? '', /signature verification failed/);
});

test('a proof for the Hub does not work for a Relay, and the other way round', async (t) => {
  for (const [clientLink, serverLink] of [
    [HUB_LINK, RUNNER_LINK],
    [RUNNER_LINK, HUB_LINK],
  ] as const) {
    assert.ok(await handshake(t, { clientLink, serverLink }));
  }
});

test('messages sent directly after the proof wait until the server is checked', async (t) => {
  for (const expected of [serverKey, otherKey]) {
    const { client, accepted } = await connect(t);
    const received: string[] = [];
    const clientSide = authenticateToServer(client, RUNNER_LINK, {
      id: 'run_1',
      keyPair: clientKey,
      serverKey: () => expected.publicKey,
      listen: () => client.on('message', (data) => received.push(data.toString())),
    });
    clientSide.catch(() => {});
    const { confirm } = await authenticateClient(accepted, RUNNER_LINK, {
      onClaimedId: () => {},
      findPublicKey: async () => clientKey.publicKey,
      identity: () => ({ keyPair: serverKey, keyChanges: [] }),
    });
    confirm();
    accepted.send('first');
    accepted.send('second');
    await clientSide.catch(() => {});
    accepted.send('third');
    accepted.close();
    await once(client, 'close');
    assert.deepEqual(received, expected === serverKey ? ['first', 'second', 'third'] : []);
  }
});
