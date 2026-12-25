import { unwatchFile, watchFile } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { mcpNameSchema, type PrivateAddress } from '@mcp-platform/shared';
import type { Logger } from 'pino';
import { readApprovals } from './approvals/address-approvals.ts';
import { parseMcpConfig } from './config/parse-mcp-config.ts';
import { RunnerServer } from './host-runner/runner-server.ts';
import { HubConnection } from './hub-connection/hub-connection.ts';
import { keepCaches } from './mcp/keep-caches.ts';
import { McpRegistry } from './mcp-registry.ts';
import { type Pairing, readPairing, saveHubKey } from './pairing/pairing.ts';

const RELAY_CONNECTION_PATH = '/api/v1/relay-connection';

export interface RelayOptions {
  pairingFile: string;
  runnerFile: string;
  runnerPort: number;
  configFile: string;
  approvalsFile: string;
  launcherSocket: string;
  env: Record<string, string | undefined>;
  logger: Logger;
  /** Polling also works for files that Docker shares from the host, where change events can get lost. */
  pollIntervalMs?: number;
}

/** Runs the MCPs from `mcp.json` and offers them to the Hub. It follows changes of its files while it runs. */
export class Relay {
  readonly #options: RelayOptions;
  readonly #logger: Logger;
  readonly #registry: McpRegistry;
  readonly #runner: RunnerServer;
  #approvals: Record<string, PrivateAddress[]> = {};
  #approvalRead = 0;
  #pairing: Pairing | null = null;
  #hub: HubConnection | undefined;

  constructor(options: RelayOptions) {
    this.#options = options;
    this.#logger = options.logger;
    this.#runner = new RunnerServer({
      file: options.runnerFile,
      port: options.runnerPort,
      logger: options.logger,
      onChange: () => this.#registry.runnerChanged(),
      onApproval: (mcp) => this.#registry.restartHost(mcp),
    });
    this.#registry = new McpRegistry(
      options.logger,
      () => this.#hub?.sendMcps(),
      {
        socketPath: options.launcherSocket,
        allowedAddresses: (mcp) => (Object.hasOwn(this.#approvals, mcp) ? (this.#approvals[mcp] ?? []) : []),
      },
      this.#runner,
    );
  }

  async start(): Promise<void> {
    const { configFile, approvalsFile, pairingFile, runnerFile, pollIntervalMs = 2000 } = this.#options;
    watchFile(runnerFile, { interval: pollIntervalMs }, () => void this.#runner.reload());
    await this.#runner.start();
    await this.#loadApprovals();
    await this.#loadConfig();
    await this.#loadPairing();
    if (!this.#hub) {
      this.#logger.info(
        { event: 'waiting_for_pairing' },
        'Waiting for setup. Pair this Relay with "relay pair <hub address>"',
      );
    }
    watchFile(configFile, { interval: pollIntervalMs }, () => void this.#loadConfig());
    watchFile(approvalsFile, { interval: pollIntervalMs }, () => void this.#loadApprovals());
    watchFile(pairingFile, { interval: pollIntervalMs }, () => void this.#loadPairing());
  }

  async close(): Promise<void> {
    unwatchFile(this.#options.configFile);
    unwatchFile(this.#options.approvalsFile);
    unwatchFile(this.#options.pairingFile);
    unwatchFile(this.#options.runnerFile);
    this.#hub?.close();
    try {
      await this.#registry.close();
    } finally {
      await this.#runner.close();
    }
  }

  /** A broken file never stops MCPs that already run. */
  async #loadConfig(): Promise<void> {
    const { configFile, env } = this.#options;
    try {
      const { entries, errors, warnings } = parseMcpConfig(await readFile(configFile, 'utf8'), env);
      for (const { name, message } of errors) {
        this.#logger.error({ event: 'mcp_config_invalid', mcp: name }, message);
      }
      for (const { name, message } of warnings) {
        this.#logger.warn({ event: 'mcp_config_warning', mcp: name }, message);
      }
      this.#registry.apply(entries);
      // An entry with an error still exists, so it keeps its cache.
      void this.#deleteOldCaches([...entries, ...errors].map(({ name }) => name));
      this.#logger.info({ event: 'mcp_config_loaded', mcps: entries.map(({ name }) => name) }, 'Loaded mcp.json');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        this.#logger.warn(
          { event: 'mcp_config_missing', configFile },
          'There is no mcp.json. Add it, and the Relay reads it by itself',
        );
        return;
      }
      this.#logger.error(
        { event: 'mcp_config_failed', configFile, error },
        'Could not read mcp.json. Nothing was changed',
      );
    }
  }

  async #deleteOldCaches(names: string[]): Promise<void> {
    try {
      const mcps = names.filter((name) => mcpNameSchema.safeParse(name).success);
      await keepCaches(this.#options.launcherSocket, mcps);
    } catch (error) {
      this.#logger.warn(
        { event: 'cache_cleanup_failed', error },
        'Could not ask the Launcher to delete old package caches. The next change of mcp.json tries it again',
      );
    }
  }

  /** A broken file changes nothing, so no MCP gets an address that is not approved. */
  async #loadApprovals(): Promise<void> {
    const { approvalsFile } = this.#options;
    const read = ++this.#approvalRead;
    try {
      const { addresses } = await readApprovals(approvalsFile);
      if (read !== this.#approvalRead) {
        return;
      }
      const before = this.#approvals;
      this.#approvals = addresses;
      for (const mcp of new Set([...Object.keys(before), ...Object.keys(addresses)])) {
        if (!isDeepStrictEqual(before[mcp], this.#approvals[mcp])) {
          this.#logger.info(
            { event: 'approvals_changed', mcp, addresses: this.#approvals[mcp] ?? [] },
            'Approvals changed',
          );
          this.#registry.restart(mcp);
        }
      }
    } catch (error) {
      this.#logger.error(
        { event: 'approvals_failed', approvalsFile, error },
        'Could not read the approved addresses. Nothing was changed',
      );
    }
  }

  async #loadPairing(): Promise<void> {
    const { pairingFile, logger } = this.#options;
    try {
      const pairing = await readPairing(pairingFile);
      if (!pairing || (this.#pairing && sameConnection(this.#pairing, pairing))) {
        return;
      }
      this.#pairing = pairing;
      this.#hub?.close();
      const url = new URL(RELAY_CONNECTION_PATH, pairing.hubUrl);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      this.#hub = new HubConnection({
        ...pairing,
        url: url.href,
        mcps: () => this.#registry.mcps(),
        callTool: (call) => this.#registry.callTool(call),
        onHubKeyChange: (publicKey) => saveHubKey(pairingFile, publicKey),
        logger,
      });
      this.#hub.start();
    } catch (error) {
      this.#logger.error(
        { event: 'pairing_failed', error },
        'Could not read the pairing. Pair this Relay again with "relay pair"',
      );
    }
  }
}

/** The open connection already knows a new Hub key, so only the other values need a new connection. */
function sameConnection(a: Pairing, b: Pairing): boolean {
  return isDeepStrictEqual([a.hubUrl, a.relayId, a.keyPair], [b.hubUrl, b.relayId, b.keyPair]);
}
