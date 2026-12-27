import {
  createKeyPair,
  HUB_IDENTITY,
  keyPairSchema,
  type ManagementLevel,
  managementLevelSchema,
  type PublicKey,
  publicKeySchema,
  RELAY_PAIRING_PATH,
  type RelayKeyChangeRequest,
  type RelayPairingRequest,
  readPrivateFile,
  relayPairingResponseSchema,
  relayPublicKeyPath,
  replacePrivateFile,
  signProof,
} from '@exposemcp/shared';
import { z } from 'zod';
import { PAIRING_HTTP_TIMEOUT_MS } from './pairing-constants.ts';
import { pairingErrors } from './pairing-errors.ts';

const pairingSchema = z.object({
  hubUrl: z.string(),
  relayId: z.string(),
  hubPublicKey: publicKeySchema,
  keyPair: keyPairSchema,
  managementLevel: managementLevelSchema.default('off'),
  /** A key that the Hub may already know. It is kept until the change is complete, so an interrupted change can be repeated. */
  nextKeyPair: keyPairSchema.optional(),
});
export type Pairing = z.infer<typeof pairingSchema>;

/** Reads and validates saved Relay pairing details, returning null when the file is absent. */
export function readPairing(file: string): Promise<Pairing | null> {
  return readPrivateFile(file, pairingSchema);
}

/** Checks a backed-up pairing using the runtime schema without leaking its content. */
export function validatePairingBackup(text: string): void {
  const parsed = pairingSchema.safeParse(parseJson(text));
  if (!parsed.success) {
    throw pairingErrors.invalidExportPairing();
  }
  parseHubUrl(parsed.data.hubUrl);
}

/** Creates a new key pair and gives the public key to the Hub. The private key never leaves this machine (BE-26). */
export async function pairWithHub(file: string, hubUrl: string, token: string): Promise<Pairing> {
  const url = parseHubUrl(hubUrl);
  const keyPair = await createKeyPair();
  const paired = relayPairingResponseSchema.parse(
    await send(url, 'POST', RELAY_PAIRING_PATH, { token, publicKey: keyPair.publicKey }),
  );
  const pairing: Pairing = { ...paired, hubUrl: url.origin, keyPair, managementLevel: 'off' };
  await replacePrivateFile(file, pairing);
  return pairing;
}

/** Changes the key of this Relay without pairing again. The current key signs the new one (BE-27). */
export async function rotateRelayKey(file: string): Promise<void> {
  const pairing = await readPairing(file);
  if (!pairing) {
    throw pairingErrors.relayNotPaired();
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
  await send(new URL(hubUrl), 'PUT', relayPublicKeyPath(relayId), { publicKey, proof });
  const { nextKeyPair: _done, ...current } = pairing;
  const managementLevel = (await readPairing(file))?.managementLevel ?? 'off';
  await replacePrivateFile(file, { ...current, keyPair: nextKeyPair, managementLevel });
}

/** Saves the local management level of a paired Relay. */
export async function saveManagementLevel(file: string, level: ManagementLevel): Promise<void> {
  const pairing = await readPairing(file);
  if (!pairing) {
    throw pairingErrors.relayNotPaired();
  }
  await replacePrivateFile(file, { ...pairing, managementLevel: level });
}

/** Saves the new trusted Hub key without recreating a missing pairing file. */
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
    throw pairingErrors.invalidHubUrl();
  }
  return url;
}

/** Sends a pairing or key-change request and translates the Hub's error reply. */
async function send(
  hub: URL,
  method: 'POST' | 'PUT',
  path: string,
  body: RelayPairingRequest | RelayKeyChangeRequest,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(new URL(path, hub), {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(PAIRING_HTTP_TIMEOUT_MS),
    });
  } catch (cause) {
    throw pairingErrors.hubUnreachable(hub.origin, cause);
  }
  const text = await response.text();
  if (response.ok) {
    return text ? JSON.parse(text) : undefined;
  }
  const problem = z.object({ detail: z.string(), code: z.string(), requestId: z.string() }).safeParse(parseJson(text));
  if (problem.success) {
    const { detail, code, requestId } = problem.data;
    throw pairingErrors.hubReportedProblem(detail, code, requestId);
  }
  throw pairingErrors.hubRejectedRequest(hub.origin, response.status);
}

/** Parses a JSON response, returning undefined when the response is not valid JSON. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
