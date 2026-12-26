import { z } from 'zod';
import { hubKeyChangeSchema } from '../identity/hub-key-change.ts';

const nonce = z.string().length(43);
const proof = z.string().max(2000);

/** 1. The Hub sends a random value. */
export const challengeSchema = z.object({ type: z.literal('challenge'), protocolVersion: z.number().int(), nonce });

/** 2. The Relay proves its identity and sends its own random value. */
export const authenticateSchema = z.object({
  type: z.literal('authenticate'),
  protocolVersion: z.number().int(),
  relayId: z.string().min(1).max(100),
  nonce,
  proof,
});

/** 3. The Hub proves its identity. After this, both sides trust the connection. */
export const authenticatedSchema = z.object({
  type: z.literal('authenticated'),
  proof,
  /** Every planned change of the Hub key, oldest first, so a Relay that was offline can follow them (BE-27). */
  keyChanges: z.array(hubKeyChangeSchema).max(100),
});
