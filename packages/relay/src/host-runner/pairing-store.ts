import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, rmdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  createKeyPair,
  createPrivateFile,
  keyPairSchema,
  keyThumbprint,
  publicKeySchema,
  readPrivateFile,
  replacePrivateFile,
  type runnerPairingSchema,
} from '@mcp-platform/shared';
import { z } from 'zod';

const TOKEN_TTL_MS = 15 * 60_000;
const runnerFileSchema = z.strictObject({
  keyPair: keyPairSchema,
  runner: z
    .strictObject({ id: z.string().min(1).max(100), publicKey: publicKeySchema, pairedAt: z.iso.datetime() })
    .nullable(),
  pairing: z.strictObject({ hash: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: z.iso.datetime() }).nullable(),
});

type RunnerFile = z.infer<typeof runnerFileSchema>;

/** Reads the current state without creating or modifying it. */
export function readRunnerFile(file: string): Promise<RunnerFile | null> {
  return readPrivateFile(file, runnerFileSchema);
}

/** Opens a new pairing window without changing the currently paired runner. */
export function issueRunnerToken(file: string): Promise<{ token: string; expiresAt: string }> {
  return withRunnerFileLock(file, async () => {
    const current = await readRunnerFile(file);
    const keyPair = current?.keyPair ?? (await createKeyPair());
    const token = `host_${randomBytes(32).toString('base64url')}.${await keyThumbprint(keyPair.publicKey)}`;
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
    const next = {
      keyPair,
      runner: current?.runner ?? null,
      pairing: { hash: tokenHash(token).toString('hex'), expiresAt },
    };
    await (current ? replacePrivateFile(file, next) : createPrivateFile(file, next));
    return { token, expiresAt };
  });
}

/** Consumes a valid token and replaces the runner in the same file update. */
export function pairRunner(file: string, { token, publicKey }: z.infer<typeof runnerPairingSchema>) {
  return withRunnerFileLock(file, async () => {
    const current = await readRunnerFile(file);
    const pending = current?.pairing;
    if (
      !current ||
      !pending ||
      !timingSafeEqual(tokenHash(token), Buffer.from(pending.hash, 'hex')) ||
      Date.parse(pending.expiresAt) <= Date.now()
    ) {
      return null;
    }
    const runner = { id: randomUUID(), publicKey, pairedAt: new Date().toISOString() };
    await replacePrivateFile(file, { ...current, runner, pairing: null });
    return { runnerId: runner.id, relayPublicKey: current.keyPair.publicKey };
  });
}

/** Removes the runner and cancels any pending pairing token, preserving the Relay identity. */
export function unpairRunner(file: string): Promise<void> {
  return withRunnerFileLock(file, async () => {
    const current = await readRunnerFile(file);
    if (current?.runner || current?.pairing) {
      await replacePrivateFile(file, { ...current, runner: null, pairing: null });
    }
  });
}

/** Stores only a digest of the token. */
function tokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/** Serializes file updates across the service and separate CLI processes. */
async function withRunnerFileLock<T>(file: string, run: () => Promise<T>): Promise<T> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const lock = resolve(`${file}.lock`);
  const deadline = Date.now() + 2_000;
  while (true) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw cause;
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `The host runner pairing file is locked: ${lock}. Delete this folder only when no other pairing command is running.`,
          { cause },
        );
      }
      await sleep(25);
    }
  }
  try {
    return await run();
  } finally {
    await rmdir(lock);
  }
}
