import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { readManagedConfig } from '@exposemcp/relay/config/managed-mcps.ts';
import {
  cleanProvenance,
  configFileIdentity,
  type Provenance,
  parseProvenance,
} from '@exposemcp/relay/config/managed-provenance.ts';
import { type McpConfig, parseMcpConfig } from '@exposemcp/relay/config/parse-mcp-config.ts';
import { readPairing, validatePairingBackup } from '@exposemcp/relay/pairing/pairing.ts';
import type { RelayPaths } from '@exposemcp/relay/paths.ts';
import {
  backupTimestamp,
  checkRestoreTargets,
  fileSystemErrorCodes,
  fileSystemModes,
  type ManagementLevel,
  makeBackupDirectory,
  managementLevelSchema,
  RELAY_ENV_FILENAME,
  RELAY_HUB_MCPS_FILENAME,
  RELAY_MCP_CONFIG_FILENAME,
  RELAY_PAIRING_FILENAME,
  readBackup,
  readBackupPassword,
  restoreFiles,
  writeBackup,
} from '@exposemcp/shared';
import { cliErrors } from './cli-errors.ts';

interface RelayBackupPaths {
  [RELAY_ENV_FILENAME]: string;
  [RELAY_HUB_MCPS_FILENAME]: string;
  [RELAY_MCP_CONFIG_FILENAME]: string;
  [RELAY_PAIRING_FILENAME]: string;
}

export interface RelayRestoreResult {
  saved: string | null;
  warnings: McpConfig['errors'];
  /** The level in the export, if it was higher than the level of this Relay and therefore not restored (BE-79). */
  skippedManagementLevel: ManagementLevel | null;
}

/** Maps the backed-up files, in installation order. */
function backupPaths(paths: RelayPaths): RelayBackupPaths {
  return {
    [RELAY_ENV_FILENAME]: paths.env,
    [RELAY_HUB_MCPS_FILENAME]: paths.hubMcps,
    [RELAY_MCP_CONFIG_FILENAME]: paths.config,
    [RELAY_PAIRING_FILENAME]: paths.pairing,
  };
}

/** Reads bytes verbatim and treats only a missing file as optional. */
async function readOptionalFile(path: string): Promise<string | undefined> {
  try {
    return (await readFile(path)).toString('base64');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.notFound) {
      return undefined;
    }
    throw error;
  }
}

/** Exports whichever Relay data files exist, without touching the running Relay. */
export async function exportRelay(
  paths: RelayPaths,
  output: string | undefined,
  getPassword: () => Promise<string> = () => readBackupPassword(true),
): Promise<string> {
  const [config, ownership] = await Promise.all([readOptionalFile(paths.config), readOptionalFile(paths.hubMcps)]);
  const files = {
    [RELAY_HUB_MCPS_FILENAME]: await exportOwnership(paths.config, config, ownership),
    [RELAY_ENV_FILENAME]: await readOptionalFile(paths.env),
    [RELAY_MCP_CONFIG_FILENAME]: config,
    [RELAY_PAIRING_FILENAME]: await readOptionalFile(paths.pairing),
  };
  if (Object.values(files).every((value) => value === undefined)) {
    throw cliErrors.noRelayDataToExport();
  }
  const file = resolve(output ?? `exposemcp-relay-${backupTimestamp()}.age`);
  await writeBackup(file, 'relay', files, await getPassword());
  return file;
}

/** Normalizes valid snapshots and preserves original bytes if either file cannot be parsed. */
async function exportOwnership(
  path: string,
  config: string | undefined,
  ownership: string | undefined,
): Promise<string | undefined> {
  if (ownership === undefined || config === undefined) {
    return ownership;
  }
  try {
    const provenance = parseProvenance(decodeText(Buffer.from(ownership, 'base64'), RELAY_HUB_MCPS_FILENAME));
    const { mcpServers } = readManagedConfig(decodeText(Buffer.from(config, 'base64'), RELAY_MCP_CONFIG_FILENAME));
    const normalized = cleanProvenance(provenance, mcpServers, await configFileIdentity(path));
    return Buffer.from(JSON.stringify(normalized)).toString('base64');
  } catch {
    return ownership;
  }
}

/** Rejects invalid text and NUL bytes without exposing the content. */
function decodeText(bytes: Buffer, name: string): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw cliErrors.invalidExportFile(name);
  }
  if (text.includes('\0')) {
    throw cliErrors.invalidExportFile(name);
  }
  return text;
}

/** Applies the runtime parser, preserving its per-MCP warnings for the owner. */
function configWarnings(
  config: Buffer | undefined,
  env: Buffer | undefined,
  provenance: Provenance | null,
): McpConfig['errors'] {
  let secrets: ReturnType<typeof parseEnv> = {};
  if (env) {
    const text = decodeText(env, RELAY_ENV_FILENAME);
    try {
      secrets = parseEnv(text);
    } catch {
      throw cliErrors.invalidExportEnv();
    }
  }
  if (!config) {
    return [];
  }
  return parseMcpConfig(
    decodeText(config, RELAY_MCP_CONFIG_FILENAME),
    { ...secrets, ...process.env },
    { provenance, configFile: null },
  ).errors;
}

/** Checks the pairing of an export. A restore never gives the Hub more rights than it has now (BE-79). */
async function keepManagementLevel(
  file: string,
  bytes: Buffer | undefined,
): Promise<{ pairing: Buffer | undefined; skippedManagementLevel: ManagementLevel | null }> {
  if (!bytes) {
    return { pairing: undefined, skippedManagementLevel: null };
  }
  const exported = validatePairingBackup(decodeText(bytes, RELAY_PAIRING_FILENAME));
  // A restore also repairs a damaged pairing, so an unreadable one only counts as "off".
  const managementLevel = (await readPairing(file).catch(() => null))?.managementLevel ?? 'off';
  const { options } = managementLevelSchema;
  if (options.indexOf(exported.managementLevel) <= options.indexOf(managementLevel)) {
    return { pairing: bytes, skippedManagementLevel: null };
  }
  return {
    pairing: Buffer.from(JSON.stringify({ ...exported, managementLevel })),
    skippedManagementLevel: exported.managementLevel,
  };
}

/** Authenticates and validates a Relay export before replacing any active files. */
export async function restoreRelay(
  paths: RelayPaths,
  file: string,
  replace: boolean,
  getPassword: (confirm?: boolean) => Promise<string> = readBackupPassword,
): Promise<RelayRestoreResult> {
  const archive = await readBackup(file, 'relay', await getPassword());
  const filesByName = backupPaths(paths);
  const config =
    archive[RELAY_MCP_CONFIG_FILENAME] === undefined
      ? undefined
      : Buffer.from(archive[RELAY_MCP_CONFIG_FILENAME], 'base64');
  const env =
    archive[RELAY_ENV_FILENAME] === undefined ? undefined : Buffer.from(archive[RELAY_ENV_FILENAME], 'base64');
  const managed = archive[RELAY_HUB_MCPS_FILENAME];
  let provenance: Provenance | null = null;
  if (managed !== undefined) {
    const value = decodeText(Buffer.from(managed, 'base64'), RELAY_HUB_MCPS_FILENAME);
    provenance = parseProvenance(value);
  }
  const warnings = configWarnings(config, env, provenance);
  // Validate pairing in memory with its existing schema before creating a staging folder.
  const pairing =
    archive[RELAY_PAIRING_FILENAME] === undefined ? undefined : Buffer.from(archive[RELAY_PAIRING_FILENAME], 'base64');
  const { pairing: restoredPairing, skippedManagementLevel } = await keepManagementLevel(paths.pairing, pairing);
  const destinations = Object.values(filesByName);
  await checkRestoreTargets(destinations, replace);
  await makeBackupDirectory(paths.backups);
  const stage = await mkdtemp(join(paths.backups, '.restore-'));
  try {
    const contents = {
      [RELAY_HUB_MCPS_FILENAME]: managed === undefined ? undefined : Buffer.from(managed, 'base64'),
      [RELAY_ENV_FILENAME]: env,
      [RELAY_MCP_CONFIG_FILENAME]: config,
      [RELAY_PAIRING_FILENAME]: restoredPairing,
    };
    const staged = new Map<string, string>();
    for (const name of Object.keys(filesByName) as (keyof typeof filesByName)[]) {
      const bytes = contents[name];
      if (bytes === undefined) {
        continue;
      }
      const next = join(stage, name);
      await writeFile(next, bytes, { flag: 'wx', mode: fileSystemModes.ownerOnlyFileMode });
      staged.set(filesByName[name], next);
    }
    const marker = join(stage, '.restored');
    const generation = randomUUID();
    await writeFile(marker, generation, { flag: 'wx', mode: fileSystemModes.ownerOnlyFileMode });
    await writeFile(paths.restoreInProgress, generation, { flag: 'wx', mode: fileSystemModes.ownerOnlyFileMode }).catch(
      (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.alreadyExists) {
          throw cliErrors.restoreInProgress(resolve(paths.restoreInProgress));
        }
        throw error;
      },
    );
    try {
      const saved = await restoreFiles(paths.backups, destinations, staged, replace, () =>
        rename(marker, paths.restoreMarker),
      );
      return { saved, warnings, skippedManagementLevel };
    } finally {
      // Atomically end the attempt and leave its generation for readers that overlapped a rollback.
      await rename(paths.restoreInProgress, paths.restoreFinished);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
