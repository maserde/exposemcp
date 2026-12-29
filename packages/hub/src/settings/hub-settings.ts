import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Encryption } from './encryption.ts';
import { HUB_SETTINGS_NAME, SESSION_PASSWORD_RANDOM_BYTES } from './settings-constants.ts';
import type { SettingsRepository } from './settings-repository.ts';

const savedSchema = z.object({
  /** The address of the Hub, such as https://hub.example.com. */
  publicUrl: z.string(),
  ownerEmail: z.string(),
  /** Known after the first login. From then on, the email is not used to recognize the owner. */
  ownerUserId: z.string().nullable(),
  /** Signs the browser session identifier. */
  sessionPassword: z.string(),
});
export type HubSettings = z.infer<typeof savedSchema>;

export class HubSettingsStore {
  private readonly settings: SettingsRepository;
  private readonly encryption: Encryption;

  constructor(settings: SettingsRepository, encryption: Encryption) {
    this.settings = settings;
    this.encryption = encryption;
  }

  /** Returns null before the first setup. */
  async find(): Promise<HubSettings | null> {
    const saved = savedSchema.nullable().parse(await this.settings.find(HUB_SETTINGS_NAME));
    return saved && { ...saved, sessionPassword: await this.encryption.decrypt(saved.sessionPassword) };
  }

  /** Also ends every open login, because the login cookies cannot be read any more. */
  async setUp({ publicUrl, ownerEmail }: Pick<HubSettings, 'publicUrl' | 'ownerEmail'>): Promise<void> {
    await this.save({
      publicUrl,
      ownerEmail: ownerEmail.toLowerCase(),
      ownerUserId: null,
      sessionPassword: randomBytes(SESSION_PASSWORD_RANDOM_BYTES).toString('base64url'),
    });
  }

  /** Links only the first verified subject for this setup, even across concurrent callbacks. */
  async claimOwner(ownerUserId: string, expected: HubSettings): Promise<boolean> {
    let linked = false;
    await this.settings.transaction(async (saved) => {
      await saved.lockHubSettings();

      const store = new HubSettingsStore(saved, this.encryption);
      const current = await store.find();
      if (!current || current.sessionPassword !== expected.sessionPassword) {
        return;
      }

      if (current.ownerUserId === null) {
        await store.save({ ...current, ownerUserId });
      }

      linked = current.ownerUserId === null || current.ownerUserId === ownerUserId;
    });

    return linked;
  }

  /** Persists Hub settings with the session password encrypted. */
  private async save(settings: HubSettings): Promise<void> {
    await this.settings.save(HUB_SETTINGS_NAME, {
      ...settings,
      sessionPassword: await this.encryption.encrypt(settings.sessionPassword),
    });
  }
}
