import { createHash } from 'node:crypto';
import { HUB_IDENTITY } from '@exposemcp/shared/identity/identity-constants.ts';
import type { KeyPair, PublicKey } from '@exposemcp/shared/identity/key-pair.ts';
import { type ProofSubject, signProof, verifyProof } from '@exposemcp/shared/identity/proof.ts';

export interface ManageProofInput {
  relayId: string;
  hubNonce: string;
  relayNonce: string;
  id: string;
  requestId: string;
  change: string;
}

/** Binds a proof to the exact operation text and the current connection. */
function subject({ relayId, hubNonce, relayNonce, id, requestId, change }: ManageProofInput): ProofSubject {
  return {
    issuer: HUB_IDENTITY,
    audience: relayId,
    purpose: 'manage_mcps',
    id,
    requestId,
    hubNonce,
    relayNonce,
    changeSha256: createHash('sha256').update(change, 'utf8').digest('hex'),
  };
}

/** Signs an MCP management operation using the current Hub key. */
export function signManageProof(keyPair: KeyPair, input: ManageProofInput): Promise<string> {
  return signProof(keyPair, subject(input));
}

/** Verifies the MCP management operation before the Relay parses it. */
export function verifyManageProof(proof: string, key: PublicKey, input: ManageProofInput): Promise<void> {
  return verifyProof(proof, key, subject(input));
}
