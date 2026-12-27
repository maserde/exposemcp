import { unwatchFile, watchFile } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { configLogEvents } from '@exposemcp/relay/config/config-constants.ts';
import { ManagedMcps, type ManagedRequest } from '@exposemcp/relay/config/managed-mcps.ts';
import { parseMcpConfig } from '@exposemcp/relay/config/parse-mcp-config.ts';
import { HubConnection, type ToolCall } from '@exposemcp/relay/hub-connection/hub-connection.ts';
import { type Pairing, readPairing, saveHubKey } from '@exposemcp/relay/pairing/pairing.ts';
import { pairingLogEvents } from '@exposemcp/relay/pairing/pairing-constants.ts';
import {
  fileSystemErrorCodes,
  type ManagedResult,
  type ManagementLevel,
  type McpSummary,
  type PublicKey,
  RELAY_CONNECTION_PATH,
  type ToolResult,
} from '@exposemcp/shared';
import type { Logger } from 'pino';
import { McpRegistry } from './mcp-registry.ts';
import type { RelayPaths } from './paths.ts';
import { relayConstants, relayLogEvents } from './relay-constants.ts';

export interface RelayOptions {
  paths: RelayPaths;
  env: Record<string, string | undefined>;
  logger: Logger;
  /** Shorter in tests. */
  pollIntervalMs?: number;
}

type RelayFileChange = 'config' | 'pairing' | 'all';

interface ConfigFiles {
  text: string | null;
  envText: string | null;
}

interface RestoreObservation {
  modifiedAt: number;
  seenAt: number;
  warned: boolean;
}

/** Runs the MCPs from `mcp.json` and offers them to the Hub. It follows changes of its files while it runs. */
export class Relay {
  private readonly options: RelayOptions;
  private readonly logger: Logger;
  private readonly registry: McpRegistry;
  private readonly managedMcps: ManagedMcps;
  private pairing: Pairing | null = null;
  private hub: HubConnection | undefined;
  private loads: Promise<void> = Promise.resolve();
  private readonly stop = new AbortController();
  private lastRestore: string | null | undefined;
  private restoreObservation: RestoreObservation | undefined;
  private appliedConfig: ConfigFiles | undefined;

  constructor(options: RelayOptions) {
    this.options = options;
    this.logger = options.logger;
    this.registry = new McpRegistry(options.logger, () => this.hub?.sendMcps());
    this.managedMcps = new ManagedMcps({
      ...options,
      restoreIsActive: (): Promise<boolean> => this.restoreIsActive(),
      apply: (value): void => this.applyConfig({ status: 'fulfilled', value }, false),
    });
  }

  /** Watches the Relay settings for changes and loads the initial MCP configuration and Hub pairing. */
  async start(): Promise<void> {
    const { paths, pollIntervalMs: interval = relayConstants.filePollIntervalMs } = this.options;
    watchFile(paths.config, { interval }, () => void this.load('config'));
    watchFile(paths.env, { interval }, () => void this.load('config'));
    watchFile(paths.pairing, { interval }, () => void this.load('pairing'));
    watchFile(paths.restoreMarker, { interval }, (current) => {
      if (current.nlink > 0) {
        void this.load('all');
      }
    });
    await this.load('all');
    if (!this.hub && !this.stop.signal.aborted) {
      this.logger.info({ event: pairingLogEvents.waitingForPairing.event }, pairingLogEvents.waitingForPairing.message);
    }
  }

  /** Stops file watching and Hub reconnection, and waits for MCP shutdown and queued loads. */
  async close(): Promise<void> {
    const { paths } = this.options;
    this.stop.abort();
    unwatchFile(paths.config);
    unwatchFile(paths.env);
    unwatchFile(paths.pairing);
    unwatchFile(paths.restoreMarker);
    this.hub?.close();
    await this.registry.close();
    await this.loads;
  }

  /** Serializes startup and watcher loads so a newer snapshot cannot apply before an older one. */
  private load(change: RelayFileChange): Promise<void> {
    this.loads = this.loads
      .then(() => this.reload(change))
      .catch((error: unknown): void => {
        if (!this.stop.signal.aborted) {
          this.logger.error(
            { event: relayLogEvents.restoreCheckFailed.event, error },
            relayLogEvents.restoreCheckFailed.message,
          );
        }
      });
    return this.loads;
  }

  /** Places an authenticated management operation on the same queue as file loads. */
  private manage(pairing: Pairing, request: ManagedRequest): Promise<ManagedResult> {
    const restore = this.restoreIsActive().catch(() => true);
    const result = this.loads.then(async () => this.managedMcps.run(pairing, request, await restore));
    this.loads = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Validates the entire read before applying it, including when a complete rollback fell between the checks. */
  private async reload(change: RelayFileChange): Promise<void> {
    const { paths } = this.options;
    const { signal } = this.stop;
    while (!signal.aborted) {
      // Reading the finished generation before the active marker (and in reverse afterwards) closes both gaps.
      const before = await readOptional(paths.restoreFinished);
      if (await this.restoreIsActive()) {
        await sleep(relayConstants.restorePollIntervalMs, undefined, { signal });
        continue;
      }
      const restored = await readOptional(paths.restoreMarker);
      const applyRestore = this.lastRestore !== undefined && restored !== null && restored !== this.lastRestore;
      const loadConfig = applyRestore || change !== 'pairing';
      const loadPairing = applyRestore || change !== 'config';
      const [config, pairing] = await Promise.allSettled([
        loadConfig ? this.readConfig() : undefined,
        loadPairing ? readPairing(paths.pairing) : undefined,
      ] as const);
      if ((await this.restoreIsActive()) || before !== (await readOptional(paths.restoreFinished))) {
        continue;
      }
      if (signal.aborted) {
        return;
      }
      this.lastRestore = restored;
      // If the pairing changed, do not publish the newly restored config to the old Hub.
      this.applyPairing(pairing, applyRestore);
      this.applyConfig(config, applyRestore);
      return;
    }
  }

  /** Lets the Relay continue after a killed restore without removing the owner's recovery marker. */
  private async restoreIsActive(): Promise<boolean> {
    const marker = this.options.paths.restoreInProgress;
    let started: number;
    try {
      started = (await stat(marker)).mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.notFound) {
        this.restoreObservation = undefined;
        return false;
      }
      throw error;
    }
    const now = performance.now();
    const observation =
      this.restoreObservation?.modifiedAt === started
        ? this.restoreObservation
        : { modifiedAt: started, seenAt: now, warned: false };
    this.restoreObservation = observation;
    if (
      Date.now() - started < relayConstants.restoreWaitMs &&
      now - observation.seenAt < relayConstants.restoreWaitMs
    ) {
      return true;
    }
    if (!observation.warned) {
      observation.warned = true;
      this.logger.warn({ event: relayLogEvents.restoreTimedOut.event, marker }, relayLogEvents.restoreTimedOut.message);
    }
    return false;
  }

  /** Reads config and substitutions without changing the registry. */
  private async readConfig(): Promise<ConfigFiles> {
    const { config, env } = this.options.paths;
    const text = await readOptional(config);
    return { text, envText: text === null ? null : await readOptional(env) };
  }

  /** A broken file never stops MCPs that already run. */
  private applyConfig(config: PromiseSettledResult<ConfigFiles | undefined>, restored: boolean): void {
    const { paths, env } = this.options;
    if (config.status === 'rejected') {
      this.configLoadFailed(config.reason);
      return;
    }
    try {
      if (config.value === undefined || isDeepStrictEqual(config.value, this.appliedConfig)) {
        return;
      }
      const { text, envText } = config.value;
      if (text === null) {
        if (restored) {
          this.registry.apply([]);
          this.appliedConfig = config.value;
          return;
        }
        this.appliedConfig = undefined;
        this.logger.warn(
          { event: configLogEvents.missing.event, configFile: paths.config },
          configLogEvents.missing.message,
        );
        return;
      }
      const secrets = parseEnv(envText ?? '');
      const { entries, errors } = parseMcpConfig(text, { ...secrets, ...env });
      for (const { name, message } of errors) {
        this.logger.error({ event: configLogEvents.invalidMcp.event, mcp: name }, message);
      }
      this.registry.apply(entries);
      this.appliedConfig = config.value;
      this.logger.info(
        { event: configLogEvents.loaded.event, mcps: entries.map(({ name }) => name) },
        configLogEvents.loaded.message,
      );
    } catch (error) {
      this.configLoadFailed(error);
    }
  }

  /** Makes the next valid read apply again even if it matches the config still running. */
  private configLoadFailed(error: unknown): void {
    this.appliedConfig = undefined;
    this.logger.error(
      { event: configLogEvents.loadFailed.event, configFile: this.options.paths.config, error },
      configLogEvents.loadFailed.message,
    );
  }

  /** Keeps the current connection on ordinary file removal, but applies the exact restored pairing. */
  private applyPairing(result: PromiseSettledResult<Pairing | null | undefined>, restored: boolean): void {
    const { paths, logger } = this.options;
    if (result.status === 'rejected') {
      this.pairingLoadFailed(result.reason);
      return;
    }
    try {
      const pairing = result.value;
      if (pairing === undefined) {
        return;
      }
      if (!pairing) {
        if (restored) {
          this.hub?.close();
          this.hub = undefined;
          this.pairing = null;
        }
        return;
      }
      if (
        this.pairing &&
        sameConnection(this.pairing, pairing) &&
        (!restored || isDeepStrictEqual(this.pairing.hubPublicKey, pairing.hubPublicKey))
      ) {
        const { managementLevel } = pairing;
        if (this.pairing.managementLevel !== managementLevel) {
          this.pairing.managementLevel = managementLevel;
          this.hub?.sendMcps();
          logger.info(
            { event: pairingLogEvents.managementLevelChanged.event, managementLevel },
            pairingLogEvents.managementLevelChanged.message,
          );
        }
        return;
      }
      this.pairing = pairing;
      this.hub?.close();
      const url = new URL(RELAY_CONNECTION_PATH, pairing.hubUrl);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      this.hub = new HubConnection({
        ...pairing,
        url: url.href,
        mcps: (): McpSummary[] => this.registry.mcps(),
        managementLevel: (): ManagementLevel => this.pairing?.managementLevel ?? 'off',
        callTool: (call: ToolCall): Promise<ToolResult> => this.registry.callTool(call),
        manage: (request): Promise<ManagedResult> => this.manage(pairing, request),
        onHubKeyChange: (publicKey: PublicKey): Promise<void> => saveHubKey(paths.pairing, publicKey),
        logger,
      });
      this.hub.start();
    } catch (error) {
      this.pairingLoadFailed(error);
    }
  }

  /** Reports a pairing read or apply error without changing its diagnostic. */
  private pairingLoadFailed(error: unknown): void {
    this.logger.error({ event: pairingLogEvents.readFailed.event, error }, pairingLogEvents.readFailed.message);
  }
}

/** The open connection already knows a new Hub key, so only the other values need a new connection. */
function sameConnection(a: Pairing, b: Pairing): boolean {
  return isDeepStrictEqual([a.hubUrl, a.relayId, a.keyPair], [b.hubUrl, b.relayId, b.keyPair]);
}

/** Reads optional Relay files without treating an I/O failure as a missing file. */
async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.notFound) {
      return null;
    }
    throw error;
  }
}
