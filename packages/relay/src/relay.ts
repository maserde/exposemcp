import { unwatchFile, watchFile } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { configLogEvents } from '@exposemcp/relay/config/config-constants.ts';
import { ManagedMcps, type ManagedRequest, readManagedConfig } from '@exposemcp/relay/config/managed-mcps.ts';
import { managedConfigLogEvents } from '@exposemcp/relay/config/managed-mcps-constants.ts';
import {
  configFileIdentity,
  type ProvenanceSnapshot,
  readProvenance,
} from '@exposemcp/relay/config/managed-provenance.ts';
import { type McpEntry, parseMcpConfig } from '@exposemcp/relay/config/parse-mcp-config.ts';
import { HubConnection, type ToolCall } from '@exposemcp/relay/hub-connection/hub-connection.ts';
import { hubConnectionErrors } from '@exposemcp/relay/hub-connection/hub-connection-errors.ts';
import { mcpErrorForLog } from '@exposemcp/relay/mcp/mcp-error-diagnostics.ts';
import { type Pairing, readPairing, saveHubKey } from '@exposemcp/relay/pairing/pairing.ts';
import { pairingLogEvents } from '@exposemcp/relay/pairing/pairing-constants.ts';
import {
  createEncryptionKey,
  type EncryptionKey,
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
  ownership?: ProvenanceSnapshot;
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
  private encryptionKey: EncryptionKey | undefined;
  private appliedEntries: McpEntry[] = [];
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
      encryptionKey: (): CryptoKey | undefined => this.encryptionKey?.privateKey,
      restoreIsActive: (): Promise<boolean> => this.restoreIsActive(),
      apply: (value): void => this.applyConfig({ status: 'fulfilled', value }, false),
    });
  }

  /** Watches the Relay settings for changes and loads the initial MCP configuration and Hub pairing. */
  async start(): Promise<void> {
    const { paths, pollIntervalMs: interval = relayConstants.filePollIntervalMs } = this.options;
    this.encryptionKey ??= await createEncryptionKey();
    watchFile(paths.hubMcps, { interval }, (current, previous) => {
      if (current.nlink > 0 || previous.nlink > 0) {
        void this.load('config');
      }
    });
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
    unwatchFile(paths.hubMcps);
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
  private manage(pairing: Pairing, request: ManagedRequest, isConnected: () => boolean): Promise<ManagedResult> {
    const restore = this.restoreIsActive().catch(() => true);
    const result = this.loads.then(async () => {
      const restoreWasActive = await restore;
      if (!isConnected()) {
        // The Hub no longer waits for this change, so the owner may already have exposed the MCP again.
        throw hubConnectionErrors.managementConnectionLost();
      }
      return this.managedMcps.run(pairing, request, restoreWasActive);
    });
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
      if (config.status === 'fulfilled' && config.value?.ownership?.provenance && config.value.text !== null) {
        try {
          const ownership = config.value.ownership;
          const servers = readManagedConfig(config.value.text).mcpServers;
          if (ownership.provenance) {
            ownership.provenance = await this.managedMcps.cleanup(
              ownership.provenance,
              servers,
              ownership.configFile,
              this.logger,
            );
          }
        } catch {
          // Preserve ownership information if the primary config cannot be parsed.
        }
      }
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
    const { paths } = this.options;
    const { config, env } = paths;
    const text = await readOptional(config);
    const configFile = await configFileIdentity(config);
    let ownership: ProvenanceSnapshot;
    try {
      ownership = { provenance: await readProvenance(paths), configFile };
    } catch (error) {
      const event = managedConfigLogEvents.provenanceUnreadable;
      const reason = error instanceof Error ? error.message : undefined;
      this.logger.error({ event: event.event, reason, error: mcpErrorForLog(error) }, event.message);
      ownership = { provenance: null, configFile, unavailable: true };
    }
    return { text, envText: text === null ? null : await readOptional(env), ownership };
  }

  /** A broken file never stops MCPs that already run. */
  private applyConfig(config: PromiseSettledResult<ConfigFiles | undefined>, restored: boolean): void {
    const { paths, env } = this.options;
    if (config.status === 'rejected') {
      this.configLoadFailed(config.reason);
      return;
    }
    try {
      if (config.value === undefined) {
        return;
      }
      const { text, envText, ownership } = config.value;
      const pending =
        ownership?.provenance && Object.values(ownership.provenance.mcps).some((record) => record.previous);
      const comparable =
        !pending && ownership ? { ...config.value, ownership: { ...ownership, configFile: null } } : config.value;
      const applied = this.appliedConfig;
      if (isDeepStrictEqual(comparable, applied)) {
        return;
      }
      if (text === null) {
        if (restored) {
          this.registry.apply([]);
          this.appliedEntries = [];
          this.appliedConfig = comparable;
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
      const { entries, errors } = parseMcpConfig(text, { ...secrets, ...env }, ownership);
      for (const { name, message } of errors) {
        this.logger.error({ event: configLogEvents.invalidMcp.event, mcp: name }, message);
      }
      if (ownership?.unavailable) {
        for (const old of this.appliedEntries) {
          if (errors.some(({ name }) => name === old.name)) {
            entries.push(old);
          }
        }
      }
      this.registry.apply(entries);
      this.appliedEntries = entries;
      this.appliedConfig = comparable;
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
        encryptionPublicKey: this.encryptionKey?.publicKey,
        manage: (request, isConnected): Promise<ManagedResult> => this.manage(pairing, request, isConnected),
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
