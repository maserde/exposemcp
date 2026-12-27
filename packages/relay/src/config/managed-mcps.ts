import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chmod, lstat, readFile, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { mcpErrorForLog } from '@exposemcp/relay/mcp/mcp-error-diagnostics.ts';
import { type Pairing, readPairing, saveHubMcpsMark } from '@exposemcp/relay/pairing/pairing.ts';
import type { RelayPaths } from '@exposemcp/relay/paths.ts';
import {
  decryptMcpSecret,
  type EncryptedSecret,
  fileSystemErrorCodes,
  fileSystemModes,
  type ManagedConfiguration,
  type ManagedEntry,
  type ManagedRefusalCode,
  type ManagedResult,
  type ManageOperation,
  managedEntrySchema,
  mcpEntrySchema,
  mcpEntrySecretNames,
  mcpSecretAddress,
  mcpTransport,
  type PublicKey,
  type RawMcpEntry,
  urlEntrySchema,
} from '@exposemcp/shared';
import type { Logger } from 'pino';
import { configErrors } from './config-errors.ts';
import { managedConfigConstants, managedConfigLogEvents } from './managed-mcps-constants.ts';
import {
  cleanProvenance,
  committedManagedPart,
  configFileIdentity,
  type ManagedPart,
  managedRecord,
  type Provenance,
  type ProvenanceSnapshot,
  readProvenance,
  selectManagedPart,
  writeProvenance,
} from './managed-provenance.ts';
import { parseMcpConfig } from './parse-mcp-config.ts';

interface RawConfig extends Record<string, unknown> {
  mcpServers: Record<string, unknown>;
}
export interface ManagedSnapshot {
  text: string;
  envText: string | null;
  ownership?: ProvenanceSnapshot;
}
export interface ManagedRequest {
  requestId: string;
  operation: ManageOperation;
  hubPublicKey: PublicKey;
}
interface ManagedMcpsOptions {
  paths: RelayPaths;
  env: Record<string, string | undefined>;
  logger: Logger;
  restoreIsActive: () => Promise<boolean>;
  apply: (snapshot: ManagedSnapshot) => void;
  encryptionKey?: () => CryptoKey | undefined;
}
interface ConfigWrite {
  text: string;
  previous: string | null;
  restoreGeneration: string | null;
  oldProvenance: Provenance | null;
  provenance: Provenance;
  changedName: string | undefined;
  hubMcpsSaved: boolean;
}

/** Reads and changes URL MCPs after the connection has authenticated the operation. */
export class ManagedMcps {
  private readonly options: ManagedMcpsOptions;
  private readonly revisionKey = randomBytes(managedConfigConstants.revisionKeyBytes);

  constructor(options: ManagedMcpsOptions) {
    this.options = options;
  }

  /** Runs management in the Relay's load queue and records only safe operation details. */
  async run(pairing: Pairing, request: ManagedRequest, restoreWasActive: boolean): Promise<ManagedResult> {
    const { logger } = this.options;
    const {
      requestId,
      operation: { name: mcp, action },
    } = request;
    const log = { requestId, mcp, action };
    const events = managedConfigLogEvents;
    logger.info({ ...log, event: events.started.event }, events.started.message);
    try {
      const result = await this.execute(pairing, request, restoreWasActive, logger.child(log));
      if (result.status === 'refused') {
        logger.warn({ ...log, event: events.refused.event, code: result.code }, events.refused.message);
      } else {
        logger.info({ ...log, event: events.finished.event }, events.finished.message);
      }
      return result;
    } catch (error) {
      logger.error(
        { ...log, event: events.failed.event, code: 'failed', error: mcpErrorForLog(error) },
        events.failed.message,
      );
      return refused('failed');
    }
  }

  /** Authorizes from disk, then checks the target and the new configuration in order. */
  private async execute(
    pairing: Pairing,
    request: ManagedRequest,
    restoreWasActive: boolean,
    logger: Logger,
  ): Promise<ManagedResult> {
    const { paths, env, restoreIsActive, apply } = this.options;
    const { hubPublicKey, operation } = request;
    const { name, action } = operation;
    let current: Pairing | null;
    try {
      current = await readPairing(paths.pairing);
    } catch (error) {
      const event = managedConfigLogEvents.pairingFailed;
      logger.error({ event: event.event, error: mcpErrorForLog(error) }, event.message);
      return refused('not_allowed');
    }
    if (!current || current.managementLevel === 'off') {
      return refused('not_allowed');
    }
    const isSameRelay = current.hubUrl === pairing.hubUrl && current.relayId === pairing.relayId;
    const hasSameKeys =
      isDeepStrictEqual(current.keyPair, pairing.keyPair) && isDeepStrictEqual(current.hubPublicKey, hubPublicKey);
    if (!isSameRelay || !hasSameKeys) {
      return refused('not_allowed');
    }
    const restoreGeneration = await readOptional(paths.restoreFinished);
    if (restoreWasActive || (await restoreIsActive())) {
      return refused('failed');
    }
    const previous = await readOptional(paths.config);
    if (previous === null && action !== 'add') {
      return refused('not_found');
    }
    const config: RawConfig = previous === null ? { mcpServers: {} } : readManagedConfig(previous);
    const exists = Object.hasOwn(config.mcpServers, name);
    if (action === 'add' && exists) {
      return refused('name_taken');
    }
    if (action !== 'add' && !exists) {
      return refused('not_found');
    }
    const raw = config.mcpServers[name];
    const existing = mcpEntrySchema.safeParse(raw);
    const writesEntry = operation.action === 'add' || operation.action === 'replace';
    const newEntry = writesEntry ? operation.entry : undefined;
    const canManageCommands = current.managementLevel === 'all';
    const isExistingEntryUrl = urlEntrySchema.safeParse(raw).success;
    const touchesNonUrlEntry = action !== 'add' && !isExistingEntryUrl;
    const writesCommand = isObject(newEntry) && Object.hasOwn(newEntry, 'command');
    if (!canManageCommands && (touchesNonUrlEntry || writesCommand)) {
      return refused('not_allowed');
    }
    if ('expectedRevision' in operation && operation.expectedRevision !== this.revision(previous ?? '')) {
      return refused('changed');
    }
    const checked = writesEntry ? managedEntrySchema.safeParse(newEntry) : undefined;
    if (checked && !checked.success) {
      return refused('invalid');
    }
    const configFile = await configFileIdentity(paths.config);
    const oldProvenance = await readProvenance(paths);
    const currentRecord = managedRecord(oldProvenance, name);
    const currentPart = selectManagedPart(raw, currentRecord, configFile);
    const committedPart = currentPart ?? committedManagedPart(currentRecord, configFile);
    if (action === 'read') {
      if ((await restoreIsActive()) || restoreGeneration !== (await readOptional(paths.restoreFinished))) {
        return refused('failed');
      }
      if (oldProvenance) {
        await this.cleanup(oldProvenance, config.mcpServers, configFile, logger);
      }
      return { status: 'done', configuration: this.configuration(existing.data, currentPart, previous ?? '') };
    }
    const entry = checked?.data;
    const provenance: Provenance = { mcps: { ...oldProvenance?.mcps } };
    let part: ManagedPart | undefined;
    if (entry) {
      const encrypted = writesEntry ? (operation.secrets ?? []) : [];
      const retained =
        existing.success && mcpSecretAddress(existing.data) === mcpSecretAddress(entry) ? committedPart : undefined;
      const secrets = await this.prepareSecrets(current.relayId, name, entry, encrypted, retained, logger);
      if ('status' in secrets) {
        return secrets;
      }
      part = { entry, ...(Object.keys(secrets.values).length ? { secrets: secrets.values } : {}) };
      config.mcpServers[name] = entry;
      provenance.mcps[name] = { ...part, ...(exists && committedPart && { previous: committedPart }) };
    } else {
      delete config.mcpServers[name];
    }
    const text = `${JSON.stringify(config, null, managedConfigConstants.indentSpaces)}\n`;
    const envText = await readOptional(paths.env);
    const parsed = parseMcpConfig(text, { ...parseEnv(envText ?? ''), ...env }, { provenance, configFile: null });
    if (entry && !parsed.entries.some((candidate) => candidate.name === name)) {
      return refused('invalid');
    }
    const result = await this.commit(
      {
        text,
        previous,
        restoreGeneration,
        oldProvenance,
        provenance,
        changedName: entry ? name : undefined,
        hubMcpsSaved: current.hubMcpsSaved ?? false,
      },
      logger,
    );
    if (result) {
      return refused(result);
    }
    try {
      const committedFile = await configFileIdentity(paths.config);
      const clean = await this.cleanup(
        provenance,
        config.mcpServers,
        committedFile,
        logger,
        action === 'remove' ? name : undefined,
      );
      apply({ text, envText, ownership: { provenance: clean, configFile: committedFile } });
    } catch (error) {
      const event = managedConfigLogEvents.applyFailed;
      logger.error({ event: event.event, error: mcpErrorForLog(error) }, event.message);
    }
    return { status: 'done', configuration: part ? this.configuration(part.entry, part, text) : null };
  }

  /** Replaces the config target atomically and rolls back provenance if the config did not commit. */
  private async commit(input: ConfigWrite, logger: Logger): Promise<ManagedRefusalCode | undefined> {
    const { paths, restoreIsActive } = this.options;
    const target = await configTarget(paths.config);
    const temporary = `${target}.${randomUUID()}.next`;
    let provenanceChanged = false;
    let committed = false;
    try {
      const mode =
        input.previous === null
          ? fileSystemModes.ownerOnlyFileMode
          : (await stat(target)).mode & fileSystemModes.permissionBitsMask;
      await writeFile(temporary, input.text, {
        flag: 'wx',
        mode: fileSystemModes.ownerOnlyFileMode,
        flush: true,
      });
      await chmod(temporary, mode);
      const record = input.changedName ? input.provenance.mcps[input.changedName] : undefined;
      if (record) {
        if (record.previous) {
          record.commitFile = (await configFileIdentity(temporary)) ?? undefined;
        }
        if (!input.hubMcpsSaved) {
          // The file comes first. A mark without a file would stop all MCPs with references after a crash.
          await writeProvenance(paths.hubMcps, input.oldProvenance ?? { mcps: {} });
          await saveHubMcpsMark(paths.pairing);
        }
        await writeProvenance(paths.hubMcps, input.provenance);
        provenanceChanged = true;
      }
      if ((await restoreIsActive()) || input.restoreGeneration !== (await readOptional(paths.restoreFinished))) {
        return 'failed';
      }
      if (target !== (await configTarget(paths.config)) || input.previous !== (await readOptional(paths.config))) {
        return 'changed';
      }
      await rename(temporary, target);
      committed = true;
    } finally {
      if (provenanceChanged && !committed) {
        try {
          await writeProvenance(paths.hubMcps, input.oldProvenance ?? { mcps: {} });
        } catch (error) {
          const event = managedConfigLogEvents.rollbackFailed;
          logger.error({ event: event.event, error: mcpErrorForLog(error) }, event.message);
        }
      }
      if (!committed) {
        await rm(temporary, { force: true });
      }
    }
    return undefined;
  }

  /** Checks all reference names and decrypts each supplied secret for this exact entry. */
  private async prepareSecrets(
    relayId: string,
    mcp: string,
    entry: ManagedEntry,
    encrypted: EncryptedSecret[],
    previous: ManagedPart | undefined,
    logger: Logger,
  ): Promise<{ values: Record<string, string> } | ManagedResult> {
    const address = mcpSecretAddress(entry);
    const names = mcpEntrySecretNames(entry);
    const supplied = new Map(encrypted.map((item) => [item.name, item.encryptedValue]));
    if (encrypted.some(({ name }) => !names.includes(name))) {
      return refused('invalid');
    }
    const saved = previous && mcpSecretAddress(previous.entry) === address ? (previous.secrets ?? {}) : {};
    const missing = names.filter((name) => !supplied.has(name) && !Object.hasOwn(saved, name));
    if (missing.length) {
      return { status: 'refused', code: 'secret_missing', secretNames: missing };
    }
    const key = this.options.encryptionKey?.();
    const values: [string, string][] = [];
    for (const name of names) {
      const encryptedValue = supplied.get(name);
      if (encryptedValue === undefined) {
        const value = saved[name];
        if (value !== undefined) {
          values.push([name, value]);
        }
        continue;
      }
      try {
        if (!key) {
          throw configErrors.managedEncryptionKeyUnavailable();
        }
        values.push([name, await decryptMcpSecret(key, encryptedValue, { relayId, mcp, address, name })]);
      } catch {
        const event = managedConfigLogEvents.secretReadFailed;
        logger.error(
          { event: event.event, secretName: name, reason: key ? 'decrypt_failed' : 'key_unavailable' },
          event.message,
        );
        return refused('secret_not_readable');
      }
    }
    return { values: Object.fromEntries(values) };
  }

  /** Retries removal of inactive provenance without changing a committed result. An uninstalled MCP loses its record. */
  async cleanup(
    provenance: Provenance,
    servers: Record<string, unknown>,
    file: string | null,
    logger: Logger,
    uninstalled?: string,
  ): Promise<Provenance> {
    const clean = cleanProvenance(provenance, servers, file);
    if (uninstalled !== undefined) {
      delete clean.mcps[uninstalled];
    }
    if (!isDeepStrictEqual(clean, provenance)) {
      try {
        await writeProvenance(this.options.paths.hubMcps, clean);
      } catch (error) {
        const event = managedConfigLogEvents.cleanupFailed;
        logger.error({ event: event.event, error: mcpErrorForLog(error) }, event.message);
        return provenance;
      }
    }
    return clean;
  }

  /** Returns an opaque revision of the full configuration text using a per-process key. */
  private revision(text: string): string {
    return createHmac('sha256', this.revisionKey).update(text).digest('hex');
  }

  /** Returns only header names for a locally written entry. */
  private configuration(
    existing: RawMcpEntry | undefined,
    part: ManagedPart | undefined,
    text: string,
  ): ManagedConfiguration {
    const fields = {
      transport: existing ? mcpTransport(existing) : null,
      headerNames: existing && 'url' in existing ? Object.keys(existing.headers ?? {}) : [],
      envNames: existing && 'command' in existing ? Object.keys(existing.env ?? {}) : [],
      revision: this.revision(text),
    };
    return part
      ? { ...fields, hidden: false, entry: part.entry, secretNames: Object.keys(part.secrets ?? {}) }
      : { ...fields, hidden: true, entry: null, secretNames: [] };
  }
}

/** Distinguishes JSON objects from arrays, null and primitives. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads the raw map without discarding unknown fields or invalid entries. */
export function readManagedConfig(text: string): RawConfig {
  const value: unknown = JSON.parse(text);
  if (!isObject(value) || !Object.hasOwn(value, 'mcpServers') || !isObject(value.mcpServers)) {
    throw configErrors.invalidServerMap();
  }
  return { ...value, mcpServers: value.mcpServers };
}

/** Creates a refusal without echoing any input. */
function refused(code: ManagedRefusalCode): ManagedResult {
  return { status: 'refused', code };
}

/** Reads an optional text file without treating other failures as missing. */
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

/** Resolves the target of the config, including a symlink whose target does not exist yet. */
async function configTarget(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== fileSystemErrorCodes.notFound) {
      throw error;
    }
  }
  try {
    if ((await lstat(file)).isSymbolicLink()) {
      return configTarget(resolve(dirname(file), await readlink(file)));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.notFound) {
      return resolve(await realpath(dirname(file)), basename(file));
    }
    throw error;
  }
  return realpath(file);
}
