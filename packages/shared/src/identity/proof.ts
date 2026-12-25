import { randomBytes } from 'node:crypto';
import { importJWK, jwtVerify, SignJWT } from 'jose';
import type { KeyPair, PublicKey } from './key-pair.ts';

const ALGORITHM = 'EdDSA';
/** The random values prevent reuse, so clocks may differ, for example after a computer wakes up. */
const CLOCK_TOLERANCE_SECONDS = 300;

export const HUB_IDENTITY = 'hub';

export interface ProofSubject {
  issuer: string;
  audience: string;
  /** Prevents that a proof for one action is accepted for another one (BE-26). */
  purpose: 'relay_connect' | 'hub_connect';
  hubNonce: string;
  relayNonce: string;
}

export function createNonce(): string {
  return randomBytes(32).toString('base64url');
}

/** A short-lived token that shows that the sender has the private key. */
export async function signProof(keyPair: KeyPair, { issuer, audience, ...claims }: ProofSubject): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: ALGORITHM })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime('30s')
    .sign(await importJWK(keyPair.privateKey, ALGORITHM));
}

/** Throws if the proof was not made by this key for exactly this subject. */
export async function verifyProof(proof: string, publicKey: PublicKey, { issuer, audience, ...claims }: ProofSubject): Promise<void> {
  const { payload } = await jwtVerify(proof, await importJWK(publicKey, ALGORITHM), {
    algorithms: [ALGORITHM],
    issuer,
    audience,
    clockTolerance: CLOCK_TOLERANCE_SECONDS,
    requiredClaims: ['exp', 'iat'],
  });
  for (const [name, expected] of Object.entries(claims)) {
    if (payload[name] !== expected) throw new Error(`The proof has a wrong "${name}"`);
  }
}
