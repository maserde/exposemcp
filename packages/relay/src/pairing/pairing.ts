import {
  createKeyPair,
  HUB_IDENTITY,
  keyPairSchema,
  type PublicKey,
  publicKeySchema,
  readPrivateFile,
  replacePrivateFile,
  signProof,
} from '@exposemcp/shared';
import { z } from 'zod';

const pairingSchema = z.object({
  hubUrl: z.string(),
  relayId: z.string(),
  hubPublicKey: publicKeySchema,
  keyPair: keyPairSchema,
  /** A key that the Hub may already know. It is kept until the change is complete, so an interrupted change can be repeated. */
  nextKeyPair: keyPairSchema.optional(),
});
export type Pairing = z.infer<typeof pairingSchema>;

const pairedSchema = z.object({ relayId: z.string(), hubPublicKey: publicKeySchema });

export function readPairing(file: string): Promise<Pairing | null> {
  return readPrivateFile(file, pairingSchema);
}

/** Checks a backed-up pairing using the runtime schema without leaking its content. */
export function validatePairingBackup(text: string): void {
  const parsed = pairingSchema.safeParse(parseJson(text));
  if (!parsed.success) {
    throw new Error('The export has an invalid relay.json file.');
  }
  parseHubUrl(parsed.data.hubUrl);
}

/** Creates a new key pair and gives the public key to the Hub. The private key never leaves this machine (BE-26). */
export async function pairWithHub(file: string, hubUrl: string, token: string): Promise<Pairing> {
  const url = parseHubUrl(hubUrl);
  const keyPair = await createKeyPair();
  const paired = pairedSchema.parse(
    await send(url, 'POST', '/api/v1/pairings', { token, publicKey: keyPair.publicKey }),
  );
  const pairing: Pairing = { ...paired, hubUrl: url.origin, keyPair };
  await replacePrivateFile(file, pairing);
  return pairing;
}

/** Changes the key of this Relay without pairing again. The current key signs the new one (BE-27). */
export async function rotateRelayKey(file: string): Promise<void> {
  const pairing = await readPairing(file);
  if (!pairing) {
    throw new Error('This Relay is not paired.');
  }
  const { relayId, hubUrl, keyPair } = pairing;
  const nextKeyPair = pairing.nextKeyPair ?? (await createKeyPair());
  await replacePrivateFile(file, { ...pairing, nextKeyPair });
  const { publicKey } = nextKeyPair;
  const proof = await signProof(keyPair, {
    issuer: relayId,
    audience: HUB_IDENTITY,
    purpose: 'change_key',
    newKey: publicKey.x,
  });
  await send(new URL(hubUrl), 'PUT', `/api/v1/relays/${relayId}/public-key`, { publicKey, proof });
  const { nextKeyPair: _done, ...current } = pairing;
  await replacePrivateFile(file, { ...current, keyPair: nextKeyPair });
}

export async function saveHubKey(file: string, hubPublicKey: PublicKey): Promise<void> {
  const pairing = await readPairing(file);
  if (pairing) {
    await replacePrivateFile(file, { ...pairing, hubPublicKey });
  }
}

/** The pairing token and the key of the Hub must not travel over an open connection. */
function parseHubUrl(text: string): URL {
  const url = URL.parse(text);
  const local = url?.hostname === 'localhost' || url?.hostname === '127.0.0.1';
  if (!url || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) {
    throw new Error('The address of the Hub must start with https://');
  }
  return url;
}

async function send(hub: URL, method: string, path: string, body: object): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(new URL(path, hub), {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch (cause) {
    throw new Error(`Could not reach the Hub at ${hub.origin}.`, { cause });
  }
  const text = await response.text();
  if (response.ok) {
    return text ? JSON.parse(text) : undefined;
  }
  const problem = z.object({ detail: z.string(), code: z.string(), requestId: z.string() }).safeParse(parseJson(text));
  throw new Error(
    problem.success
      ? `${problem.data.detail} (${problem.data.code}, requestId ${problem.data.requestId})`
      : `The Hub at ${hub.origin} answered with status ${response.status}.`,
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
