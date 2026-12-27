import { httpsUrl } from '@exposemcp/hub/http/schemas.ts';
import { z } from 'zod';
import type { Encryption } from './encryption.ts';
import { MIN_INTEGRATION_SECRET_HINT_CHARS } from './settings-constants.ts';
import type { SettingsRepository } from './settings-repository.ts';

export interface IntegrationDescription {
  name: IntegrationName;
  configured: boolean;
  settings: Record<string, string | null> | null;
}

/** The settings of each integration, and which of them is secret. */
export const integrationSchemas = {
  workos: z.strictObject({
    clientId: z.string().startsWith('client_'),
    authkitUrl: httpsUrl,
    apiKey: z.string().min(1),
  }),
  cloudflare: z.strictObject({ apiToken: z.string().min(1) }),
  loki: z.strictObject({
    url: httpsUrl,
    username: z.string().nullable().default(null),
    tenantId: z.string().nullable().default(null),
    password: z.string().min(1).nullable().default(null),
  }),
};

export type IntegrationSettings<Name extends IntegrationName> = z.output<(typeof integrationSchemas)[Name]>;

const secretFields = { workos: 'apiKey', cloudflare: 'apiToken', loki: 'password' } as const;

export const integrationNames = ['workos', 'cloudflare', 'loki'] as const satisfies (keyof typeof integrationSchemas)[];

export type IntegrationName = (typeof integrationNames)[number];

/** Reads and saves integration settings. The secret is encrypted and never leaves the Hub again (BE-11). */
export class Integrations {
  private readonly settings: SettingsRepository;
  private readonly encryption: Encryption;

  constructor(settings: SettingsRepository, encryption: Encryption) {
    this.settings = settings;
    this.encryption = encryption;
  }

  /** Returns validated integration settings with the secret decrypted, or null when unconfigured. */
  async find<Name extends IntegrationName>(name: Name): Promise<IntegrationSettings<Name> | null> {
    const saved = (await this.settings.find(name)) as Record<string, unknown> | null;
    if (!saved) {
      return null;
    }
    const secret = saved[secretFields[name]] as string | null;
    return integrationSchemas[name].parse({
      ...saved,
      [secretFields[name]]: secret && (await this.encryption.decrypt(secret)),
    }) as IntegrationSettings<Name>;
  }

  /** Stores the integration settings with its nonempty secret encrypted. */
  async save<Name extends IntegrationName>(name: Name, settings: IntegrationSettings<Name>): Promise<void> {
    const secret = (settings as Record<string, string | null>)[secretFields[name]];
    await this.settings.save(name, {
      ...settings,
      [secretFields[name]]: secret && (await this.encryption.encrypt(secret)),
    });
  }

  /** Removes saved integration settings and reports whether an entry existed. */
  delete(name: IntegrationName): Promise<boolean> {
    return this.settings.delete(name);
  }

  /** The form that the owner sees: the secret is only shown as its last 4 characters. */
  async describe(name: IntegrationName): Promise<IntegrationDescription> {
    const settings = (await this.find(name)) as Record<string, string | null> | null;
    if (!settings) {
      return { name, configured: false, settings: null };
    }
    const secret = settings[secretFields[name]];
    return {
      name,
      configured: true,
      settings: { ...settings, [secretFields[name]]: secret ? hint(secret) : null },
    };
  }
}

/** A short secret has no visible part, because 4 characters would be too much of it. */
function hint(secret: string): string {
  return `••••${secret.length >= MIN_INTEGRATION_SECRET_HINT_CHARS ? secret.slice(-4) : ''}`;
}
