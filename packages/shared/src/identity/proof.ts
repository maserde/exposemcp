import { randomBytes } from 'node:crypto';
import { importJWK, jwtVerify, SignJWT } from 'jose';
import { IDENTITY_NONCE_RANDOM_BYTES, identityConstants } from './identity-constants.ts';
import { identityErrors } from './identity-errors.ts';
import type { KeyPair, PublicKey } from './key-pair.ts';

interface ProofOptions {
  permanent?: boolean | undefined;
}

export interface ProofSubject {
  issuer: string;
  audience: string;
  /** Prevents that a proof for one action is accepted for another one (BE-26). */
  purpose: 'relay_connect' | 'hub_connect' | 'change_key' | 'manage_mcps' | 'encryption_key';
  /** Everything else that the proof is about, such as the random values of both sides. */
  [claim: string]: string;
}

/** Returns a fresh random challenge nonce encoded as URL-safe text. */
export function createNonce(): string {
  return randomBytes(IDENTITY_NONCE_RANDOM_BYTES).toString('base64url');
}

/** A signed token that shows that the sender has the private key. It is short-lived, unless `permanent` is set. */
export async function signProof(
  keyPair: KeyPair,
  { issuer, audience, ...claims }: ProofSubject,
  { permanent = false }: ProofOptions = {},
): Promise<string> {
  const token = new SignJWT(claims)
    .setProtectedHeader({ alg: identityConstants.proofAlgorithm })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt();
  if (!permanent) {
    token.setExpirationTime('30s');
  }
  return token.sign(await importJWK(keyPair.privateKey, identityConstants.proofAlgorithm));
}

/** Throws if the proof was not made by this key for exactly this subject. */
export async function verifyProof(
  proof: string,
  publicKey: PublicKey,
  { issuer, audience, ...claims }: ProofSubject,
  { permanent = false }: ProofOptions = {},
): Promise<void> {
  const { payload } = await jwtVerify(proof, await importJWK(publicKey, identityConstants.proofAlgorithm), {
    algorithms: [identityConstants.proofAlgorithm],
    issuer,
    audience,
    clockTolerance: identityConstants.clockToleranceSeconds,
    requiredClaims: permanent ? ['iat'] : ['iat', 'exp'],
  });
  for (const [name, expected] of Object.entries(claims)) {
    if (payload[name] !== expected) {
      throw identityErrors.wrongProofClaim(name);
    }
  }
}
