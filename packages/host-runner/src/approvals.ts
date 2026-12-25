import { createHash } from 'node:crypto';
import { type HostLaunch, mcpNameSchema, readPrivateFile, replacePrivateFile } from '@mcp-platform/shared';
import { z } from 'zod';

const MAX_REQUESTS = 100;

const programSchema = z.object({
  command: z.string(),
  args: z.array(z.string()),
  /** Only the names, because the values can be secrets. The fingerprint covers the values too. */
  envNames: z.array(z.string()),
  fingerprint: z.string(),
});
export type Program = z.infer<typeof programSchema>;

const approvalSchema = programSchema.extend({
  /** Null means the separate user (BE-20). */
  user: z.string().nullable(),
  folders: z.array(z.string()),
  /** Local ports that the separate user may connect to (BE-51). */
  ports: z.array(z.int().min(1).max(65_535)),
  approvedAt: z.string(),
});
export type Approval = z.infer<typeof approvalSchema>;

const approvalsSchema = z.record(mcpNameSchema, approvalSchema);
const requestsSchema = z.record(mcpNameSchema, programSchema);

/** Any change of the command, an argument or a variable gives another fingerprint (BE-05). */
export function toProgram({ command, args, env }: HostLaunch): Program {
  const variables = Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1));
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([command, args, variables]))
    .digest('hex');
  return { command, args, envNames: variables.map(([name]) => name), fingerprint };
}

/** All MCPs with the separate user share these ports, because the firewall only knows the user. */
export function allowedPorts(approvals: Record<string, Approval>): number[] {
  const ports = Object.values(approvals).flatMap((approval) => approval.ports);
  return [...new Set(ports)].sort((a, b) => a - b);
}

/** Changed only by the CLI, which needs admin rights. The service only reads it. */
export class ApprovalStore {
  readonly #file: string;

  constructor(file: string) {
    this.#file = file;
  }

  async all(): Promise<Record<string, Approval>> {
    return (await readPrivateFile(this.#file, approvalsSchema)) ?? {};
  }

  async set(mcp: string, approval: Approval): Promise<void> {
    await replacePrivateFile(this.#file, { ...(await this.all()), [mcp]: approval });
  }

  async delete(mcp: string): Promise<void> {
    const { [mcp]: _removed, ...others } = await this.all();
    await replacePrivateFile(this.#file, others);
  }
}

/** The last program that the Relay wanted to start for each MCP, so the owner can see and approve it. */
export class RequestStore {
  readonly #file: string;
  #writing: Promise<void> = Promise.resolve();

  constructor(file: string) {
    this.#file = file;
  }

  async all(): Promise<Record<string, Program>> {
    return (await readPrivateFile(this.#file, requestsSchema)) ?? {};
  }

  /** Returns false if it was already saved. Several MCPs can ask at the same time, so the changes wait for each other. */
  save(mcp: string, program: Program): Promise<boolean> {
    const saved = this.#writing.then(async () => {
      const { [mcp]: old, ...others } = await this.all();
      if (old?.fingerprint === program.fingerprint) {
        return false;
      }
      const kept = Object.entries(others).slice(-(MAX_REQUESTS - 1));
      await replacePrivateFile(this.#file, { ...Object.fromEntries(kept), [mcp]: program });
      return true;
    });
    this.#writing = saved.then(
      () => {},
      () => {},
    );
    return saved;
  }
}
