import { unwatchFile, watchFile } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { authenticateToServer, PersistentConnection, RUNNER_CONNECTION_PATH, RUNNER_LINK } from '@mcp-platform/shared';
import type { Logger } from 'pino';
import { type Approval, ApprovalStore, allowedPorts, RequestStore } from './approvals.ts';
import { Firewall } from './firewall.ts';
import { HostRuns } from './host-runs.ts';
import { findUser, SEPARATE_USER } from './os-user.ts';
import { type RunnerPairing, readPairing } from './pairing.ts';
import type { RunnerPaths } from './paths.ts';
import { createPrepare, type PrepareOptions } from './prepare-launch.ts';

const FIREWALL_CHECK_MS = 30_000;

export interface RunnerServiceOptions {
  paths: RunnerPaths;
  logger: Logger;
  pollIntervalMs?: number;
  findUser?: PrepareOptions['findUser'];
  firewall?: Pick<Firewall, 'ensure'>;
}

/** Stays connected to the Relay and runs the approved MCPs. It follows changes that the CLI makes. */
export class RunnerService {
  readonly #options: RunnerServiceOptions;
  readonly #approvalStore: ApprovalStore;
  readonly #runs: HostRuns;
  readonly #firewall: Pick<Firewall, 'ensure'>;
  #firewallTimer: NodeJS.Timeout | undefined;
  #approvals: Record<string, Approval> = {};
  #pairing: RunnerPairing | null = null;
  #connection: PersistentConnection | undefined;

  constructor(options: RunnerServiceOptions) {
    const { paths, logger, firewall = new Firewall({ node: `${paths.node}/bin/node`, logger }) } = options;
    this.#options = options;
    this.#approvalStore = new ApprovalStore(paths.approvals);
    this.#firewall = firewall;
    const prepare = createPrepare({
      paths,
      approvals: this.#approvalStore,
      requests: new RequestStore(paths.requests),
      firewall,
      logger,
      findUser: options.findUser,
    });
    this.#runs = new HostRuns({ prepare, logger });
  }

  async start(): Promise<void> {
    const { paths, logger, pollIntervalMs: interval = 1000 } = this.#options;
    await this.#loadApprovals();
    await this.#loadPairing();
    if (!this.#connection) {
      logger.info({ event: 'waiting_for_pairing' }, `Waiting for setup. Run: sudo ${paths.program} pair`);
    }
    watchFile(paths.approvals, { interval }, () => void this.#loadApprovals());
    watchFile(paths.pairing, { interval }, () => void this.#loadPairing());
    this.#firewallTimer = setInterval(() => void this.#checkFirewall(), FIREWALL_CHECK_MS);
  }

  /** A VPN program or a system update can remove the rules while MCPs run. */
  async #checkFirewall(): Promise<void> {
    const separate = Object.entries(this.#approvals).filter(([, { user }]) => user === null);
    if (separate.length === 0) {
      return;
    }
    try {
      const user = await (this.#options.findUser ?? findUser)(SEPARATE_USER);
      if (user) {
        await this.#firewall.ensure(user, allowedPorts(this.#approvals));
      }
    } catch (error) {
      this.#options.logger.error(
        { event: 'firewall_failed', error },
        'Local ports are not blocked. Stopping the MCPs of the separate user',
      );
      // They cannot start again until the firewall works, because every start checks it too.
      for (const [mcp] of separate) {
        this.#runs.approvalChanged(mcp);
      }
    }
  }

  async close(): Promise<void> {
    clearInterval(this.#firewallTimer);
    unwatchFile(this.#options.paths.approvals);
    unwatchFile(this.#options.paths.pairing);
    this.#connection?.close();
    await this.#runs.close();
  }

  /** The approval itself is read again for every start. This only finds out which MCPs must start again. */
  async #loadApprovals(): Promise<void> {
    const { logger } = this.#options;
    try {
      const before = this.#approvals;
      this.#approvals = await this.#approvalStore.all();
      for (const mcp of new Set([...Object.keys(before), ...Object.keys(this.#approvals)])) {
        if (!isDeepStrictEqual(before[mcp], this.#approvals[mcp])) {
          logger.info({ event: 'approval_changed', mcp, approved: mcp in this.#approvals }, 'An approval changed');
          this.#runs.approvalChanged(mcp);
        }
      }
    } catch (error) {
      logger.error({ event: 'approvals_failed', error }, 'Could not read the approvals. No MCP can start');
    }
  }

  async #loadPairing(): Promise<void> {
    const { paths, logger } = this.#options;
    try {
      const pairing = await readPairing(paths.pairing);
      if (!pairing || isDeepStrictEqual(pairing, this.#pairing)) {
        return;
      }
      this.#pairing = pairing;
      this.#connection?.close();
      const { runnerId: id, keyPair, relayPublicKey, port } = pairing;
      this.#connection = new PersistentConnection({
        url: `ws://127.0.0.1:${port}${RUNNER_CONNECTION_PATH}`,
        peer: 'relay',
        authenticate: async (socket) => {
          await authenticateToServer(socket, RUNNER_LINK, {
            id,
            keyPair,
            serverKey: () => relayPublicKey,
            listen: () => this.#runs.attach(socket),
          });
        },
        logger,
        maxRetryMs: 10_000,
      });
      this.#connection.start();
    } catch (error) {
      logger.error({ event: 'pairing_failed', error }, 'Could not read the pairing. Pair this runner again');
    }
  }
}
