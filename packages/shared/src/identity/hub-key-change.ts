import { z } from 'zod';
import { HUB_IDENTITY, MAX_IDENTITY_PROOF_CHARS } from './identity-constants.ts';
import { type KeyPair, type PublicKey, publicKeySchema } from './key-pair.ts';
import { type ProofSubject, signProof, verifyProof } from './proof.ts';

/** A planned change of the Hub key: the new key, signed with the old key (BE-27). */
export const hubKeyChangeSchema = z.object({
  publicKey: publicKeySchema,
  proof: z.string().max(MAX_IDENTITY_PROOF_CHARS),
});
export type HubKeyChange = z.infer<typeof hubKeyChangeSchema>;

/** Authorizes a new Hub public key with a durable proof signed by the preceding key. */
export async function signHubKeyChange(oldKeyPair: KeyPair, publicKey: PublicKey): Promise<HubKeyChange> {
  return { publicKey, proof: await signProof(oldKeyPair, subject(publicKey), { permanent: true }) };
}

/** Returns the newest key that the trusted key leads to. Changes from before the trusted key are skipped. */
export async function followHubKeyChanges(trustedKey: PublicKey, changes: HubKeyChange[]): Promise<PublicKey> {
  let key = trustedKey;
  for (const { publicKey, proof } of changes) {
    const signedByCurrentKey = await verifyProof(proof, key, subject(publicKey), { permanent: true }).then(
      () => true,
      () => false,
    );
    if (signedByCurrentKey) {
      key = publicKey;
    }
  }
  return key;
}

/** Builds the proof subject that binds a Hub key change to the new public key. */
function subject(publicKey: PublicKey): ProofSubject {
  return { issuer: HUB_IDENTITY, audience: 'relay', purpose: 'change_key', newKey: publicKey.x };
}
