import { z } from 'zod';
import { publicKeySchema } from './identity/key-pair.ts';
import { mcpNameSchema } from './launcher-protocol.ts';

/** The host runner connects to this path on the local port of its Relay (BE-37). */
export const RUNNER_CONNECTION_PATH = '/runner-connection';
/** `POST` with a `runnerPairingSchema` body. */
export const RUNNER_PAIRING_PATH = '/runner-pairings';
export const RUNNER_PORT = 7843;

/** The first part is secret. The second part is the thumbprint of the Relay's key, so the runner notices a false Relay. */
export const runnerPairingTokenSchema = z.string().regex(/^host_[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);

const id = z.string().min(1).max(100);

/** The runner sends the token and its new public key, and gets its ID and the key of the Relay. */
export const runnerPairingSchema = z.strictObject({ token: runnerPairingTokenSchema, publicKey: publicKeySchema });
export const runnerPairedSchema = z.object({ runnerId: id, relayPublicKey: publicKeySchema });

const text = z.string().max(100_000);

/** A program for the host. The runner starts it only if the owner approved exactly this (BE-05, BE-17). */
export const hostLaunchSchema = z.strictObject({
  mcp: mcpNameSchema,
  command: text.min(1),
  args: z.array(text).max(200),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), text),
});
export type HostLaunch = z.infer<typeof hostLaunchSchema>;

/** Messages from the Relay to the host runner. `id` stands for one run of one MCP. */
export const runnerRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), id, launch: hostLaunchSchema }),
  /** One JSON-RPC message for the MCP, without a line break. */
  z.strictObject({ type: z.literal('input'), id, line: z.string() }),
  z.strictObject({ type: z.literal('stop'), id }),
]);
export type RunnerRequest = z.infer<typeof runnerRequestSchema>;

/** Messages from the host runner to the Relay. A run is over after `failed` or `exited`. */
export const runnerMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('started'), id }),
  /** One line that the MCP wrote to its output, normally a JSON-RPC message. */
  z.object({ type: z.literal('output'), id, line: z.string() }),
  /** One line from the error output of the MCP. Only for the log. */
  z.object({ type: z.literal('log'), id, line: z.string() }),
  z.object({ type: z.literal('failed'), id, message: z.string() }),
  z.object({ type: z.literal('exited'), id, exitCode: z.number() }),
  /** The owner changed the approval of this MCP, so the Relay should start it again now. */
  z.object({ type: z.literal('approval_changed'), mcp: mcpNameSchema }),
]);
export type RunnerMessage = z.infer<typeof runnerMessageSchema>;
