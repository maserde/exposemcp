import { randomBytes } from 'node:crypto';
import { importJWK, jwtVerify, SignJWT } from 'jose';
import type { KeyPair, PublicKey } from './key-pair.ts';

const ALGORITHM = 'EdDSA';
/** The random values prevent reuse, so clocks may differ, for example after a computer wakes up. */
const CLOCK_TOLERANCE_SECONDS = 300;

export const HUB_IDENTITY = 'hub';
export const RELAY_IDENTITY = 'relay';

export interface ProofSubject {
  issuer: string;
  audience: string;
  /** Prevents that a proof for one action is accepted for another one (BE-26). */
  purpose: 'relay_connect' | 'hub_connect' | 'change_key' | 'runner_connect' | 'relay_accept';
  /** Everything else that the proof is about, such as the random values of both sides. */
  [claim: string]: string;
}

export function createNonce(): string {
  return randomBytes(32).toString('base64url');
}

/** A signed token that shows that the sender has the private key. It is short-lived, unless `permanent` is set. */
export async function signProof(
  keyPair: KeyPair,
  { issuer, audience, ...claims }: ProofSubject,
  { permanent = false } = {},
): Promise<string> {
  const token = new SignJWT(claims)
    .setProtectedHeader({ alg: ALGORITHM })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt();
  if (!permanent) {
    token.setExpirationTime('30s');
  }
  return token.sign(await importJWK(keyPair.privateKey, ALGORITHM));
}

/** Throws if the proof was not made by this key for exactly this subject. */
export async function verifyProof(
  proof: string,
  publicKey: PublicKey,
  { issuer, audience, ...claims }: ProofSubject,
  { permanent = false } = {},
): Promise<void> {
  const { payload } = await jwtVerify(proof, await importJWK(publicKey, ALGORITHM), {
    algorithms: [ALGORITHM],
    issuer,
    audience,
    clockTolerance: CLOCK_TOLERANCE_SECONDS,
    requiredClaims: permanent ? ['iat'] : ['iat', 'exp'],
  });
  for (const [name, expected] of Object.entries(claims)) {
    if (payload[name] !== expected) {
      throw new Error(`The proof has a wrong "${name}"`);
    }
  }
}
