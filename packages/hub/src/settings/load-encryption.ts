import { Encryption } from './encryption.ts';
import type { SettingsRepository } from './settings-repository.ts';

/** Creates the first key only when nothing is saved yet, so a lost key is never replaced silently (BE-11). */
export async function loadEncryption(file: string, settings: SettingsRepository): Promise<Encryption> {
  const encryption = await Encryption.load(file);
  if (encryption) {
    return encryption;
  }
  if (!(await settings.isEmpty())) {
    throw new Error(
      `The encryption key of the Hub is missing (${file}). Restore it from a backup. Or run "docker compose run --rm hub hub encryption create", and then set up the Hub again.`,
    );
  }
  return Encryption.create(file);
}
