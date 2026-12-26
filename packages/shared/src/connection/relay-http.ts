import { z } from 'zod';
import { publicKeySchema } from '../identity/key-pair.ts';

const MAX_PAIRING_TOKEN_CHARS = 200;
const MAX_RELAY_KEY_PROOF_CHARS = 2000;

/** Builds the key-change path from either a Relay ID or the router parameter. */
export function relayPublicKeyPath(relayId: string): string {
  return `/api/v1/relays/${relayId}/public-key`;
}

export const relayPairingRequestSchema = z.strictObject({
  token: z.string().min(1).max(MAX_PAIRING_TOKEN_CHARS),
  publicKey: publicKeySchema,
});
export type RelayPairingRequest = z.infer<typeof relayPairingRequestSchema>;

export const relayPairingResponseSchema = z.object({ relayId: z.string(), hubPublicKey: publicKeySchema });

export const relayKeyChangeRequestSchema = z.strictObject({
  publicKey: publicKeySchema,
  proof: z.string().max(MAX_RELAY_KEY_PROOF_CHARS),
});
export type RelayKeyChangeRequest = z.infer<typeof relayKeyChangeRequestSchema>;
