import { unwatchFile, watchFile } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import type { Logger } from 'pino';
import { parseMcpConfig } from './config/parse-mcp-config.ts';
import { HubConnection } from './hub-connection/hub-connection.ts';
import { McpRegistry } from './mcp-registry.ts';
import { type Pairing, readPairing, saveHubKey } from './pairing/pairing.ts';
import type { RelayPaths } from './paths.ts';

const RELAY_CONNECTION_PATH = '/api/v1/relay-connection';

export interface RelayOptions {
  paths: RelayPaths;
  env: Record<string, string | undefined>;
  logger: Logger;
  /** Shorter in tests. */
  pollIntervalMs?: number;
}

/** Runs the MCPs from `mcp.json` and offers them to the Hub. It follows changes of its files while it runs. */
export class Relay {
  readonly #options: RelayOptions;
  readonly #logger: Logger;
  readonly #registry: McpRegistry;
  #pairing: Pairing | null = null;
  #hub: HubConnection | undefined;

  constructor(options: RelayOptions) {
    this.#options = options;
    this.#logger = options.logger;
    this.#registry = new McpRegistry(options.logger, () => this.#hub?.sendMcps());
  }

  async start(): Promise<void> {
    const { paths, pollIntervalMs: interval = 2000 } = this.#options;
    await this.#loadConfig();
    await this.#loadPairing();
    if (!this.#hub) {
      this.#logger.info(
        { event: 'waiting_for_pairing' },
        'Waiting for setup. Pair this Relay with "npx @exposemcp/relay pair <hub address>"',
      );
    }
    watchFile(paths.config, { interval }, () => void this.#loadConfig());
    watchFile(paths.env, { interval }, () => void this.#loadConfig());
    watchFile(paths.pairing, { interval }, () => void this.#loadPairing());
    watchFile(paths.restoreMarker, { interval }, (current) => {
      if (current.nlink > 0) {
        void this.#reloadRestoredFiles();
      }
    });
  }

  async close(): Promise<void> {
    const { paths } = this.#options;
    unwatchFile(paths.config);
    unwatchFile(paths.env);
    unwatchFile(paths.pairing);
    unwatchFile(paths.restoreMarker);
    this.#hub?.close();
    await this.#registry.close();
  }

  /** Reloads the full restored state, including files intentionally omitted from the export. */
  async #reloadRestoredFiles(): Promise<void> {
    await this.#loadConfig(true);
    await this.#loadPairing(true);
  }

  /** A broken file never stops MCPs that already run. */
  async #loadConfig(restored = false): Promise<void> {
    const { paths, env } = this.#options;
    try {
      const text = await readOptional(paths.config);
      if (text === null) {
        if (restored) {
          this.#registry.apply([]);
          return;
        }
        this.#logger.warn(
          { event: 'mcp_config_missing', configFile: paths.config },
          'There is no mcp.json. Add it, and the Relay reads it by itself',
        );
        return;
      }
      const secrets = parseEnv((await readOptional(paths.env)) ?? '');
      const { entries, errors } = parseMcpConfig(text, { ...secrets, ...env });
      for (const { name, message } of errors) {
        this.#logger.error({ event: 'mcp_config_invalid', mcp: name }, message);
      }
      this.#registry.apply(entries);
      this.#logger.info({ event: 'mcp_config_loaded', mcps: entries.map(({ name }) => name) }, 'Loaded mcp.json');
    } catch (error) {
      this.#logger.error(
        { event: 'mcp_config_failed', configFile: paths.config, error },
        'Could not read mcp.json or its .env file. Nothing was changed',
      );
    }
  }

  /** Keeps the current connection on ordinary file removal, but applies the exact restored pairing. */
  async #loadPairing(restored = false): Promise<void> {
    const { paths, logger } = this.#options;
    try {
      const pairing = await readPairing(paths.pairing);
      if (!pairing) {
        if (restored) {
          this.#hub?.close();
          this.#hub = undefined;
          this.#pairing = null;
        }
        return;
      }
      if (
        this.#pairing &&
        sameConnection(this.#pairing, pairing) &&
        (!restored || isDeepStrictEqual(this.#pairing.hubPublicKey, pairing.hubPublicKey))
      ) {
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
        onHubKeyChange: (publicKey) => saveHubKey(paths.pairing, publicKey),
        logger,
      });
      this.#hub.start();
    } catch (error) {
      this.#logger.error(
        { event: 'pairing_failed', error },
        'Could not read the pairing. Pair this Relay again with "npx @exposemcp/relay pair"',
      );
    }
  }
}

/** The open connection already knows a new Hub key, so only the other values need a new connection. */
function sameConnection(a: Pairing, b: Pairing): boolean {
  return isDeepStrictEqual([a.hubUrl, a.relayId, a.keyPair], [b.hubUrl, b.relayId, b.keyPair]);
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}
