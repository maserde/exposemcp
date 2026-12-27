import { hubKeyChangeSchema } from '@exposemcp/shared/identity/hub-key-change.ts';
import { MAX_HUB_KEY_CHANGES, MAX_IDENTITY_PROOF_CHARS } from '@exposemcp/shared/identity/identity-constants.ts';
import { z } from 'zod';
import { HANDSHAKE_NONCE_CHARS, MAX_HANDSHAKE_RELAY_ID_CHARS } from './connection-constants.ts';

const nonce = z.string().length(HANDSHAKE_NONCE_CHARS);
const proof = z.string().max(MAX_IDENTITY_PROOF_CHARS);

/** 1. The Hub sends a random value. */
export const challengeSchema = z.object({ type: z.literal('challenge'), protocolVersion: z.number().int(), nonce });

/** 2. The Relay proves its identity and sends its own random value. */
export const authenticateSchema = z.object({
  type: z.literal('authenticate'),
  protocolVersion: z.number().int(),
  relayId: z.string().min(1).max(MAX_HANDSHAKE_RELAY_ID_CHARS),
  nonce,
  proof,
});

/** 3. The Hub proves its identity. After this, both sides trust the connection. */
export const authenticatedSchema = z.object({
  type: z.literal('authenticated'),
  proof,
  /** The newest planned changes of the Hub key, oldest first, so a Relay that was offline can follow them (BE-27, BE-73). */
  keyChanges: z.array(hubKeyChangeSchema).max(MAX_HUB_KEY_CHANGES),
});
