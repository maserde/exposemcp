import type { RawData, WebSocket } from 'ws';
import type { HubKeyChange } from '../identity/hub-key-change.ts';
import type { KeyPair, PublicKey } from '../identity/key-pair.ts';
import {
  createNonce,
  HUB_IDENTITY,
  type ProofSubject,
  RELAY_IDENTITY,
  signProof,
  verifyProof,
} from '../identity/proof.ts';
import { RELAY_PROTOCOL_VERSION, RUNNER_PROTOCOL_VERSION } from '../protocol.ts';
import { authenticatedSchema, authenticateSchema, challengeSchema, HANDSHAKE_TIMEOUT_MS } from './handshake.ts';
import { receiveMessage, sendMessage } from './socket.ts';

/** The two sides of a connection. Each link has its own purposes, so a proof for one link never works on another. */
export interface Link {
  version: number;
  server: { name: string; identity: string; purpose: ProofSubject['purpose'] };
  client: { name: string; purpose: ProofSubject['purpose'] };
}

/** From a Relay to the Hub (BE-26). */
export const HUB_LINK: Link = {
  version: RELAY_PROTOCOL_VERSION,
  server: { name: 'Hub', identity: HUB_IDENTITY, purpose: 'hub_connect' },
  client: { name: 'Relay', purpose: 'relay_connect' },
};

/** From a host runner to its Relay (BE-37). */
export const RUNNER_LINK: Link = {
  version: RUNNER_PROTOCOL_VERSION,
  server: { name: 'Relay', identity: RELAY_IDENTITY, purpose: 'relay_accept' },
  client: { name: 'host runner', purpose: 'runner_connect' },
};

export interface ClientIdentity {
  id: string;
  keyPair: KeyPair;
  /** Returns the key that the server must have now. It gets the planned key changes of the server (BE-27). */
  serverKey: (keyChanges: HubKeyChange[]) => PublicKey | Promise<PublicKey>;
  /** Adds the message listeners. It runs only after the server is checked, and gets the messages sent during the check. */
  listen?: () => void;
}

/** The client proves its identity first, and then checks the server. It returns the key of the server. */
export async function authenticateToServer(
  socket: WebSocket,
  { version, server, client }: Link,
  { id, keyPair, serverKey, listen }: ClientIdentity,
): Promise<PublicKey> {
  const challenge = await receiveMessage(socket, challengeSchema, HANDSHAKE_TIMEOUT_MS * 2);
  if (challenge.protocolVersion !== version) {
    throw new Error(
      `The ${server.name} uses protocol version ${challenge.protocolVersion}. This ${client.name} needs version ${version}.`,
    );
  }
  const nonces = { hubNonce: challenge.nonce, relayNonce: createNonce() };
  const proof = await signProof(keyPair, {
    issuer: id,
    audience: server.identity,
    purpose: client.purpose,
    ...nonces,
  });
  const answer = receiveMessage(socket, authenticatedSchema, HANDSHAKE_TIMEOUT_MS);
  // The server can send its first message directly after its proof, while the proof is still being checked here.
  const early: RawData[] = [];
  const keep = (data: RawData) => early.push(data);
  socket.once('message', () => socket.on('message', keep));
  sendMessage(socket, { type: 'authenticate', protocolVersion: version, relayId: id, nonce: nonces.relayNonce, proof });
  const { proof: serverProof, keyChanges } = await answer;
  const publicKey = await serverKey(keyChanges);
  await verifyProof(serverProof, publicKey, {
    issuer: server.identity,
    audience: id,
    purpose: server.purpose,
    ...nonces,
  });
  socket.off('message', keep);
  listen?.();
  for (const data of early) {
    socket.emit('message', data, false);
  }
  return publicKey;
}

export interface ServerIdentity {
  /** Called with the ID before it is proven, for logs and to close the connection. */
  onClaimedId: (id: string) => void;
  findPublicKey: (id: string) => Promise<PublicKey | null>;
  /** Read after the check of the client, because the key can change while the server runs. */
  identity: () => { keyPair: KeyPair; keyChanges: HubKeyChange[] };
}

/** Checks a client. Call `confirm` when everything is ready for its messages: it can send them directly after that. */
export async function authenticateClient(
  socket: WebSocket,
  { version, server, client }: Link,
  { onClaimedId, findPublicKey, identity }: ServerIdentity,
): Promise<{ id: string; confirm: () => void }> {
  const hubNonce = createNonce();
  const answer = receiveMessage(socket, authenticateSchema, HANDSHAKE_TIMEOUT_MS);
  sendMessage(socket, { type: 'challenge', protocolVersion: version, nonce: hubNonce });
  const { relayId: id, protocolVersion, nonce: relayNonce, proof } = await answer;
  onClaimedId(id);
  if (protocolVersion !== version) {
    throw new Error(
      `The ${client.name} uses protocol version ${protocolVersion}. This ${server.name} needs version ${version}.`,
    );
  }
  const publicKey = await findPublicKey(id);
  if (!publicKey) {
    throw new Error(`The ${client.name} is not paired`);
  }
  const nonces = { hubNonce, relayNonce };
  await verifyProof(proof, publicKey, { issuer: id, audience: server.identity, purpose: client.purpose, ...nonces });
  const { keyPair, keyChanges } = identity();
  const serverProof = await signProof(keyPair, {
    issuer: server.identity,
    audience: id,
    purpose: server.purpose,
    ...nonces,
  });
  if (socket.readyState !== socket.OPEN) {
    throw new Error('The connection closed during the identity check');
  }
  return { id, confirm: () => sendMessage(socket, { type: 'authenticated', proof: serverProof, keyChanges }) };
}
