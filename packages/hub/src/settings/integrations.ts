import { httpsUrl } from '@exposemcp/hub/http/schemas.ts';
import { z } from 'zod';
import type { Encryption } from './encryption.ts';
import { HUB_SETTINGS_NAME, LOGIN_PROVIDER_SETTING, MIN_INTEGRATION_SECRET_HINT_CHARS } from './settings-constants.ts';
import { integrationErrors } from './settings-errors.ts';
import type { SettingsRepository } from './settings-repository.ts';

export interface IntegrationDescription {
  name: IntegrationName;
  configured: boolean;
  settings: Record<string, string | null> | null;
}

/** Validates the original spelling without normalizing an issuer path or trailing slash. */
export const providerAddress = z.string().refine((value) => {
  if (!URL.canParse(value) || !/^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/.test(value) || /[\s\\]/.test(value)) {
    return false;
  }

  const address = new URL(value);
  const local = address.hostname === 'localhost' || address.hostname === '127.0.0.1';

  return address.protocol === 'https:' || local;
}, integrationErrors.invalidProviderAddress);

const oidcClient = z.strictObject({
  issuerUrl: providerAddress,
  clientId: z.string().trim().min(1),
  clientSecret: z.string().min(1),
});

export const providerNames = z.enum(['workos', 'keycloak', 'oidc']);

export type ProviderName = z.infer<typeof providerNames>;

const providerIdentity = z.object({ name: providerNames, identity: z.string().min(1) });

export type ProviderIdentity = z.infer<typeof providerIdentity>;

/** The settings of each integration, and which of them is secret. */
export const integrationSchemas = {
  keycloak: oidcClient,
  oidc: oidcClient.extend({ invitationUrl: providerAddress.nullable().default(null) }),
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

const secretFields = {
  workos: 'apiKey',
  keycloak: 'clientSecret',
  oidc: 'clientSecret',
  cloudflare: 'apiToken',
  loki: 'password',
} as const;

export const integrationNames = [
  'workos',
  'cloudflare',
  'loki',
  'keycloak',
  'oidc',
] as const satisfies (keyof typeof integrationSchemas)[];

export type IntegrationName = (typeof integrationNames)[number];

/** Reads and saves integration settings. The secret is encrypted and never leaves the Hub again (BE-11). */
export class Integrations {
  private readonly settings: SettingsRepository;
  private readonly encryption: Encryption;

  constructor(settings: SettingsRepository, encryption: Encryption) {
    this.settings = settings;
    this.encryption = encryption;
  }

  /** Reads the provider at each use, including Hubs installed before the setting existed. */
  async activeProvider(): Promise<ProviderIdentity | null> {
    const saved = await this.settings.find(LOGIN_PROVIDER_SETTING);
    if (saved !== null) {
      return providerIdentity.parse(saved);
    }

    const identity = await this.settings.legacyAuthkitUrl();

    return identity ? { name: 'workos', identity } : null;
  }

  /** Refuses a different identity before sending any credentials to a candidate provider. */
  async assertProvider(candidate: ProviderIdentity): Promise<void> {
    const current = await this.activeProvider();
    if (current && (current.name !== candidate.name || current.identity !== candidate.identity)) {
      throw integrationErrors.providerChangeRequired();
    }

    if (!current && candidate.name !== 'workos' && (await this.settings.find(HUB_SETTINGS_NAME))) {
      throw integrationErrors.providerChangeRequired();
    }
  }

  /** Binds the identity and saves the encrypted client in the caller's transaction. */
  async saveProvider(candidate: ProviderIdentity, values: IntegrationSettings<ProviderName>): Promise<void> {
    await this.assertProvider(candidate);
    await this.settings.insertMissing(LOGIN_PROVIDER_SETTING, candidate);

    await this.assertProvider(candidate);
    await this.save(candidate.name, values);
  }

  /** Applies a tested update without permitting an integration request to select the first provider. */
  async updateProvider(candidate: ProviderIdentity, values: IntegrationSettings<ProviderName>): Promise<void> {
    await this.settings.transaction(async (saved) => {
      if (!(await saved.find(HUB_SETTINGS_NAME))) {
        throw integrationErrors.providerChangeRequired();
      }

      await new Integrations(saved, this.encryption).saveProvider(candidate, values);
    });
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
  async delete(name: IntegrationName): Promise<boolean> {
    if (providerNames.safeParse(name).success) {
      const current = await this.activeProvider();
      if (current) {
        await this.settings.insertMissing(LOGIN_PROVIDER_SETTING, current);
      }
    }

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
