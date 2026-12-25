import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Decrypter, Encrypter } from 'age-encryption';
import { z } from 'zod';
import { readSecret } from './cli/read-secret.ts';

const VERSION = 1;
const file = z.base64();
const envelope = z.strictObject({
  kind: z.enum(['hub', 'relay']),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  files: z.unknown(),
});
const fileSchemas = {
  hub: z.strictObject({ 'hub.sqlite': file, 'encryption-key.json': file, 'hub-identity.json': file }),
  relay: z
    .strictObject({ 'mcp.json': file.optional(), '.env': file.optional(), 'relay.json': file.optional() })
    .refine((files) => Object.values(files).some((value) => value !== undefined)),
};
type Kind = keyof typeof fileSchemas;
type BackupFiles<K extends Kind> = z.input<(typeof fileSchemas)[K]>;

export const BACKUP_SECRET_WARNING =
  'This export contains keys and secrets. Without the password, it cannot be opened.';
export const BACKUP_IDENTITY_WARNING = 'Do not run two copies with the same identity at the same time.';

/** Uses filename-safe UTC timestamps that sort in creation order. */
export function backupTimestamp(now = new Date()): string {
  return now.toISOString().replaceAll(':', '-');
}

/** Prompts without echo and asks for confirmation only on a terminal. */
export async function readBackupPassword(confirm = false): Promise<string> {
  const password = await readSecret('Backup password (hidden): ');
  requirePassword(password);
  if (confirm && process.stdin.isTTY && password !== (await readSecret('Confirm backup password (hidden): '))) {
    throw new Error('Backup passwords do not match.');
  }
  return password;
}

/** Enforces the same password policy at the format boundary. */
function requirePassword(password: string): void {
  if ([...password].length < 12) {
    throw new Error('The backup password must be at least 12 characters.');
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
    throw new Error('Invalid files for this backup.');
  }
  const encrypter = new Encrypter();
  encrypter.setPassphrase(password);
  let ciphertext: Uint8Array;
  try {
    ciphertext = await encrypter.encrypt(
      JSON.stringify({ kind, version: VERSION, createdAt: new Date().toISOString(), files }),
    );
  } catch {
    throw new Error('Could not encrypt the backup.');
  }
  const dir = await mkdtemp(join(dirname(path), '.export-'));
  try {
    const temporary = join(dir, 'export.age');
    await writeFile(temporary, ciphertext, { flag: 'wx', mode: 0o600 });
    try {
      await link(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error('The export file already exists. Choose a different path.');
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
    throw new Error('Could not decrypt the export. The password is wrong or the file is damaged.');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('The export does not contain valid backup JSON.');
  }
  const parsed = envelope.safeParse(value);
  if (!parsed.success) {
    throw new Error('The export has an invalid backup format.');
  }
  if (parsed.data.kind !== kind) {
    throw new Error(
      kind === 'hub' ? 'Cannot restore a Relay export in the Hub.' : 'Cannot restore a Hub export in the Relay.',
    );
  }
  if (parsed.data.version !== VERSION) {
    throw new Error('The export uses an unsupported backup format version.');
  }
  const files = fileSchemas[kind].safeParse(parsed.data.files);
  if (!files.success) {
    throw new Error('The export contains invalid backup files.');
  }
  return files.data as BackupFiles<K>;
}
