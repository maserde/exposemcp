import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chmod, lstat, readFile, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { mcpErrorForLog } from '@exposemcp/relay/mcp/mcp-error-diagnostics.ts';
import { type Pairing, readPairing } from '@exposemcp/relay/pairing/pairing.ts';
import type { RelayPaths } from '@exposemcp/relay/paths.ts';
import {
  createPrivateFile,
  fileSystemErrorCodes,
  fileSystemModes,
  type ManagedConfiguration,
  type ManagedRefusalCode,
  type ManagedResult,
  type ManagedUrlEntry,
  type ManageOperation,
  managedUrlEntrySchema,
  type PublicKey,
  readPrivateFile,
  urlEntrySchema,
} from '@exposemcp/shared';
import type { Logger } from 'pino';
import { z } from 'zod';
import { configErrors } from './config-errors.ts';
import { managedConfigConstants, managedConfigLogEvents } from './managed-mcps-constants.ts';
import { parseMcpConfig } from './parse-mcp-config.ts';

const provenanceSchema = z.looseObject({
  mcps: z.record(z.string(), z.looseObject({ entry: managedUrlEntrySchema })),
});
type Provenance = z.output<typeof provenanceSchema>;
interface RawConfig extends Record<string, unknown> {
  mcpServers: Record<string, unknown>;
}
export interface ManagedSnapshot {
  text: string;
  envText: string | null;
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
}
interface ConfigWrite {
  text: string;
  previous: string | null;
  restoreGeneration: string | null;
  oldProvenance: Provenance | null;
  provenance: Provenance;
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
    if (
      !current ||
      current.managementLevel === 'off' ||
      current.hubUrl !== pairing.hubUrl ||
      current.relayId !== pairing.relayId ||
      !isDeepStrictEqual(current.keyPair, pairing.keyPair) ||
      !isDeepStrictEqual(current.hubPublicKey, hubPublicKey)
    ) {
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
    const config: RawConfig = previous === null ? { mcpServers: {} } : readConfig(previous);
    const exists = Object.hasOwn(config.mcpServers, name);
    if (action === 'add' && exists) {
      return refused('name_taken');
    }
    if (action !== 'add' && !exists) {
      return refused('not_found');
    }
    const raw = config.mcpServers[name];
    const existing = urlEntrySchema.safeParse(raw);
    if (
      action !== 'add' &&
      (!isObject(raw) || !Object.hasOwn(raw, 'url') || Object.hasOwn(raw, 'command') || !existing.success)
    ) {
      return refused('not_allowed');
    }
    if ('expectedRevision' in operation && operation.expectedRevision !== this.revision(previous ?? '')) {
      return refused('changed');
    }
    const checked =
      action === 'add' || action === 'replace' ? managedUrlEntrySchema.safeParse(operation.entry) : undefined;
    if (checked && !checked.success) {
      return refused('invalid');
    }
    const oldProvenance = await readPrivateFile(paths.hubMcps, provenanceSchema);
    if (action === 'read' && existing.success) {
      if ((await restoreIsActive()) || restoreGeneration !== (await readOptional(paths.restoreFinished))) {
        return refused('failed');
      }
      const known = oldProvenance?.mcps;
      const saved = known && Object.hasOwn(known, name) ? known[name]?.entry : undefined;
      const entry = saved && isDeepStrictEqual(saved, raw) ? saved : null;
      return { status: 'done', configuration: this.configuration(existing.data, entry, previous ?? '') };
    }
    const entry = checked?.data;
    const provenance: Provenance = { ...oldProvenance, mcps: { ...oldProvenance?.mcps } };
    if (entry) {
      config.mcpServers[name] = entry;
      provenance.mcps[name] = { entry };
    } else {
      delete config.mcpServers[name];
    }
    for (const savedName of Object.keys(provenance.mcps)) {
      if (!Object.hasOwn(config.mcpServers, savedName)) {
        delete provenance.mcps[savedName];
      }
    }
    const text = `${JSON.stringify(config, null, managedConfigConstants.indentSpaces)}\n`;
    const envText = await readOptional(paths.env);
    const parsed = parseMcpConfig(text, { ...parseEnv(envText ?? ''), ...env });
    if (entry && !parsed.entries.some((candidate) => candidate.name === name)) {
      return refused('invalid');
    }
    const result = await this.commit({ text, previous, restoreGeneration, oldProvenance, provenance }, logger);
    if (result) {
      return refused(result);
    }
    try {
      apply({ text, envText });
    } catch (error) {
      const event = managedConfigLogEvents.applyFailed;
      logger.error({ event: event.event, error: mcpErrorForLog(error) }, event.message);
    }
    return { status: 'done', configuration: entry ? this.configuration(entry, entry, text) : null };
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
      await writeFile(temporary, input.text, { flag: 'wx', mode: fileSystemModes.ownerOnlyFileMode });
      await chmod(temporary, mode);
      await writeProvenance(paths.hubMcps, input.provenance);
      provenanceChanged = true;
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
          await writeProvenance(paths.hubMcps, input.oldProvenance);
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

  /** Returns an opaque revision of the full configuration text using a per-process key. */
  private revision(text: string): string {
    return createHmac('sha256', this.revisionKey).update(text).digest('hex');
  }

  /** Returns only header names for a locally written entry. */
  private configuration(existing: ManagedUrlEntry, entry: ManagedUrlEntry | null, text: string): ManagedConfiguration {
    const fields = {
      transport: existing.type,
      headerNames: Object.keys(existing.headers ?? {}),
      revision: this.revision(text),
    };
    return entry ? { ...fields, hidden: false, entry } : { ...fields, hidden: true, entry: null };
  }
}

/** Distinguishes JSON objects from arrays, null and primitives. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads the raw map without discarding unknown fields or invalid entries. */
function readConfig(text: string): RawConfig {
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

/** Replaces the provenance privately without leaving a staging file behind. */
async function writeProvenance(path: string, data: Provenance | null): Promise<void> {
  if (!data) {
    await rm(path, { force: true });
    return;
  }
  const temporary = [path, randomUUID(), 'next'].join('.');
  try {
    await createPrivateFile(temporary, data);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
