import { z } from 'zod';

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
export const authenticatedSchema = z.object({ type: z.literal('authenticated'), proof });

export const HANDSHAKE_TIMEOUT_MS = 10_000;

/** WebSocket close codes from 4000 are free for applications. */
export const CLOSE_CODES = { replaced: 4000, refused: 4001, unpaired: 4003, protocolError: 4400 } as const;
