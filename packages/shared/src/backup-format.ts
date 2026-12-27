import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readSecret } from '@exposemcp/shared/cli/read-secret.ts';
import { Decrypter, Encrypter } from 'age-encryption';
import { z } from 'zod';
import {
  backupFormat,
  HUB_DATABASE_FILENAME,
  HUB_ENCRYPTION_KEY_FILENAME,
  HUB_IDENTITY_FILENAME,
  RELAY_ENV_FILENAME,
  RELAY_HUB_MCPS_FILENAME,
  RELAY_MCP_CONFIG_FILENAME,
  RELAY_PAIRING_FILENAME,
} from './backup-constants.ts';
import { backupErrors } from './backup-errors.ts';
import { fileSystemErrorCodes, fileSystemModes } from './file-system-constants.ts';

const file = z.base64();
const envelope = z.strictObject({
  kind: z.enum(['hub', 'relay']),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  files: z.unknown(),
});
const fileSchemas = {
  hub: z.strictObject({
    [HUB_DATABASE_FILENAME]: file,
    [HUB_ENCRYPTION_KEY_FILENAME]: file,
    [HUB_IDENTITY_FILENAME]: file,
  }),
  relay: z
    .strictObject({
      [RELAY_MCP_CONFIG_FILENAME]: file.optional(),
      [RELAY_ENV_FILENAME]: file.optional(),
      [RELAY_HUB_MCPS_FILENAME]: file.optional(),
      [RELAY_PAIRING_FILENAME]: file.optional(),
    })
    .refine((files) => Object.values(files).some((value) => value !== undefined)),
};
type Kind = keyof typeof fileSchemas;
type BackupFiles<K extends Kind> = z.input<(typeof fileSchemas)[K]>;

export const BACKUP_SECRET_WARNING =
  'This export contains keys and secrets. Without the password, it cannot be opened.';
export const BACKUP_IDENTITY_WARNING = 'Do not run two copies with the same identity at the same time.';

/** Uses filename-safe UTC timestamps that sort in creation order. */
export function backupTimestamp(now: Date = new Date()): string {
  return now.toISOString().replaceAll(':', '-');
}

/** Prompts without echo and asks for confirmation only on a terminal. */
export async function readBackupPassword(confirm: boolean = false): Promise<string> {
  const password = await readSecret('Backup password (hidden): ');
  requirePassword(password);
  if (confirm && process.stdin.isTTY && password !== (await readSecret('Confirm backup password (hidden): '))) {
    throw backupErrors.passwordMismatch();
  }
  return password;
}

/** Enforces the same password policy at the format boundary. */
function requirePassword(password: string): void {
  if ([...password].length < backupFormat.minimumPasswordChars) {
    throw backupErrors.passwordTooShort();
  }
}

/** Writes a complete private age file without replacing any existing file. */
export async function writeBackup<K extends Kind>(
  path: string,
  kind: K,
  files: BackupFiles<K>,
  password: string,
): Promise<void> {
  requirePassword(password);
  if (!fileSchemas[kind].safeParse(files).success) {
    throw backupErrors.invalidBackupFiles();
  }
  const encrypter = new Encrypter();
  encrypter.setPassphrase(password);
  let ciphertext: Uint8Array;
  try {
    ciphertext = await encrypter.encrypt(
      JSON.stringify({ kind, version: backupFormat.version, createdAt: new Date().toISOString(), files }),
    );
  } catch {
    throw backupErrors.encryptionFailed();
  }
  const dir = await mkdtemp(join(dirname(path), '.export-'));
  try {
    const temporary = join(dir, 'export.age');
    await writeFile(temporary, ciphertext, { flag: 'wx', mode: fileSystemModes.ownerOnlyFileMode });
    try {
      await link(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.alreadyExists) {
        throw backupErrors.exportAlreadyExists();
      }
      throw error;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Authenticates the export and validates its metadata and exact file allowlist. */
export async function readBackup<K extends Kind>(path: string, kind: K, password: string): Promise<BackupFiles<K>> {
  requirePassword(password);
  const ciphertext = await readFile(path);
  const decrypter = new Decrypter();
  decrypter.addPassphrase(password);
  let text: string;
  try {
    text = await decrypter.decrypt(ciphertext, 'text');
  } catch {
    throw backupErrors.decryptionFailed();
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw backupErrors.invalidBackupJson();
  }
  const parsed = envelope.safeParse(value);
  if (!parsed.success) {
    throw backupErrors.invalidBackupFormat();
  }
  if (parsed.data.kind !== kind) {
    throw kind === 'hub' ? backupErrors.relayExportForHub() : backupErrors.hubExportForRelay();
  }
  if (parsed.data.version !== backupFormat.version) {
    throw backupErrors.unsupportedBackupVersion();
  }
  const files = fileSchemas[kind].safeParse(parsed.data.files);
  if (!files.success) {
    throw backupErrors.invalidExportFiles();
  }
  return files.data as BackupFiles<K>;
}
