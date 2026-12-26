import { Encryption } from './encryption.ts';
import { settingsErrors } from './settings-errors.ts';
import type { SettingsRepository } from './settings-repository.ts';

/** Creates the first key only when nothing is saved yet, so a lost key is never replaced silently (BE-11). */
export async function loadEncryption(file: string, settings: SettingsRepository): Promise<Encryption> {
  const encryption = await Encryption.load(file);
  if (encryption) {
    return encryption;
  }
  if (!(await settings.isEmpty())) {
    throw settingsErrors.missingEncryptionKey(file);
  }
  return Encryption.create(file);
}
