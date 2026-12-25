import { z } from 'zod';

/** The Launcher listens on this path of its Unix socket. */
export const LAUNCHER_PATH = '/';

/** `mcp.json` uses the same rule. The name becomes part of container and volume names. */
export const mcpNameSchema = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/);

/** A private address that the owner approved for one MCP (BE-40). Only an exact address and port, never a range. */
export const privateAddressSchema = z.strictObject({
  host: z.union([z.literal('host.docker.internal'), z.ipv4()]),
  port: z.int().min(1).max(65_535),
});
export type PrivateAddress = z.infer<typeof privateAddressSchema>;

const text = z.string().max(100_000);
const args = z.array(text).max(200);

/** What to start. There is no field for Docker settings, so a Relay cannot ask for them (BE-32). */
export const launchSchema = z.strictObject({
  mcp: mcpNameSchema,
  source: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('package'), command: z.enum(['npx', 'uvx']), args }),
    z.strictObject({
      type: z.literal('image'),
      image: z
        .string()
        .max(300)
        .regex(/^[a-z0-9][a-z0-9._/:@-]*$/i, 'This is not a valid image name.'),
      args,
    }),
  ]),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), text),
  allow: z.array(privateAddressSchema).max(50),
});
export type Launch = z.infer<typeof launchSchema>;

/**
 * Messages from the Relay to the Launcher. The first message decides what the connection is for:
 * - `start` runs one MCP. The MCP stops when the connection closes.
 * - `keep` deletes the package caches of all MCPs that are not in the list (BE-36). The answer is `done`.
 */
export const launcherRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), launch: launchSchema }),
  /** One JSON-RPC message for the MCP, without a line break. */
  z.strictObject({ type: z.literal('input'), line: z.string() }),
  z.strictObject({ type: z.literal('keep'), mcps: z.array(mcpNameSchema) }),
]);
export type LauncherRequest = z.infer<typeof launcherRequestSchema>;

/** Messages from the Launcher to the Relay. After `failed`, `exited` and `done`, it closes the connection. */
export const launcherMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('started') }),
  /** One line that the MCP wrote to its output, normally a JSON-RPC message. */
  z.object({ type: z.literal('output'), line: z.string() }),
  /** One line from the error output of the MCP, or progress while it starts. Only for the log. */
  z.object({ type: z.literal('log'), line: z.string() }),
  z.object({ type: z.literal('failed'), message: z.string() }),
  z.object({ type: z.literal('exited'), exitCode: z.number() }),
  z.object({ type: z.literal('done') }),
]);
export type LauncherMessage = z.infer<typeof launcherMessageSchema>;
