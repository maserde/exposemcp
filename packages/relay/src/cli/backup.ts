import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import {
  backupTimestamp,
  checkRestoreTargets,
  fileSystemErrorCodes,
  makeBackupDirectory,
  readBackup,
  readBackupPassword,
  restoreFiles,
  writeBackup,
} from '@exposemcp/shared';
import { type McpConfig, parseMcpConfig } from '../config/parse-mcp-config.ts';
import { validatePairingBackup } from '../pairing/pairing.ts';
import type { RelayPaths } from '../paths.ts';
import { cliErrors } from './cli-errors.ts';

interface RelayBackupPaths {
  '.env': string;
  'mcp.json': string;
  'relay.json': string;
}

export interface RelayRestoreResult {
  saved: string | null;
  warnings: McpConfig['errors'];
}

/** Maps only the three backed-up files, in installation order. */
function backupPaths(paths: RelayPaths): RelayBackupPaths {
  return { '.env': paths.env, 'mcp.json': paths.config, 'relay.json': paths.pairing };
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
  const files = {
    '.env': await readOptionalFile(paths.env),
    'mcp.json': await readOptionalFile(paths.config),
    'relay.json': await readOptionalFile(paths.pairing),
  };
  if (Object.values(files).every((value) => value === undefined)) {
    throw cliErrors.noRelayDataToExport();
  }
  const file = resolve(output ?? `exposemcp-relay-${backupTimestamp()}.age`);
  await writeBackup(file, 'relay', files, await getPassword());
  return file;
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
function configWarnings(config: Buffer | undefined, env: Buffer | undefined): McpConfig['errors'] {
  let secrets: ReturnType<typeof parseEnv> = {};
  if (env) {
    const text = decodeText(env, '.env');
    try {
      secrets = parseEnv(text);
    } catch {
      throw cliErrors.invalidExportEnv();
    }
  }
  if (!config) {
    return [];
  }
  return parseMcpConfig(decodeText(config, 'mcp.json'), { ...secrets, ...process.env }).errors;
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
  const config = archive['mcp.json'] === undefined ? undefined : Buffer.from(archive['mcp.json'], 'base64');
  const env = archive['.env'] === undefined ? undefined : Buffer.from(archive['.env'], 'base64');
  const warnings = configWarnings(config, env);
  // Validate pairing in memory with its existing schema before creating a staging folder.
  const pairing = archive['relay.json'] === undefined ? undefined : Buffer.from(archive['relay.json'], 'base64');
  if (pairing) {
    validatePairingBackup(decodeText(pairing, 'relay.json'));
  }
  const destinations = Object.values(filesByName);
  await checkRestoreTargets(destinations, replace);
  await makeBackupDirectory(paths.backups);
  const stage = await mkdtemp(join(paths.backups, '.restore-'));
  try {
    const contents = { '.env': env, 'mcp.json': config, 'relay.json': pairing };
    const staged = new Map<string, string>();
    for (const name of Object.keys(filesByName) as (keyof typeof filesByName)[]) {
      const bytes = contents[name];
      if (bytes === undefined) {
        continue;
      }
      const next = join(stage, name);
      await writeFile(next, bytes, { flag: 'wx', mode: 0o600 });
      staged.set(filesByName[name], next);
    }
    const marker = join(stage, '.restored');
    const generation = randomUUID();
    await writeFile(marker, generation, { flag: 'wx', mode: 0o600 });
    await writeFile(paths.restoreInProgress, generation, { flag: 'wx', mode: 0o600 }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.alreadyExists) {
        throw cliErrors.restoreInProgress(resolve(paths.restoreInProgress));
      }
      throw error;
    });
    try {
      const saved = await restoreFiles(paths.backups, destinations, staged, replace, () =>
        rename(marker, paths.restoreMarker),
      );
      return { saved, warnings };
    } finally {
      // Atomically end the attempt and leave its generation for readers that overlapped a rollback.
      await rename(paths.restoreInProgress, paths.restoreFinished);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
