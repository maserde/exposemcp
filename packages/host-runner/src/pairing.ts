import {
  createKeyPair,
  keyPairSchema,
  keyThumbprint,
  publicKeySchema,
  RUNNER_PAIRING_PATH,
  readPrivateFile,
  replacePrivateFile,
  runnerPairedSchema,
  runnerPairingTokenSchema,
} from '@mcp-platform/shared';
import { z } from 'zod';

const pairingSchema = z.object({
  runnerId: z.string(),
  port: z.int(),
  relayPublicKey: publicKeySchema,
  keyPair: keyPairSchema,
});
export type RunnerPairing = z.infer<typeof pairingSchema>;

export function readPairing(file: string): Promise<RunnerPairing | null> {
  return readPrivateFile(file, pairingSchema);
}

/** Pairs this runner with the Relay on this machine. It also replaces a lost key (BE-27). */
export async function pairWithRelay(file: string, port: number, token: string): Promise<RunnerPairing> {
  if (!runnerPairingTokenSchema.safeParse(token).success) {
    throw new Error('This is not a pairing token. Create one with "relay runner pair" in the Relay container.');
  }
  const keyPair = await createKeyPair();
  const address = `http://127.0.0.1:${port}`;
  let response: Response;
  try {
    response = await fetch(new URL(RUNNER_PAIRING_PATH, address), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, publicKey: keyPair.publicKey }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch (cause) {
    throw new Error(`Could not reach the Relay at ${address}. Is it running?`, { cause });
  }
  if (!response.ok) {
    throw new Error(
      response.status === 401
        ? 'The Relay refused the token. It is unknown, expired or already used. Create a new one.'
        : `The Relay answered with status ${response.status}.`,
    );
  }
  const { runnerId, relayPublicKey } = runnerPairedSchema.parse(await response.json());
  // Another local program could use the port while the Relay is stopped. It does not have the right key.
  if ((await keyThumbprint(relayPublicKey)) !== token.split('.')[1]) {
    throw new Error('The program at this port is not your Relay. Nothing was saved.');
  }
  const pairing = { runnerId, port, relayPublicKey, keyPair };
  await replacePrivateFile(file, pairing);
  return pairing;
}
