import type { ActiveLoginProvider } from '@exposemcp/hub/integrations/active-login-provider.ts';
import type { LogDelivery } from '@exposemcp/hub/integrations/loki/log-delivery.ts';
import { toLokiConfig } from '@exposemcp/hub/integrations/loki/log-delivery.ts';
import { testLoki } from '@exposemcp/hub/integrations/loki/loki-sender.ts';
import type { PublicAddresses } from '@exposemcp/hub/modules/external-resources/public-addresses.ts';
import type { IntegrationDescription } from '@exposemcp/hub/settings/integrations.ts';
import {
  type IntegrationName,
  type IntegrationSettings,
  type Integrations,
  integrationNames,
  providerNames,
} from '@exposemcp/hub/settings/integrations.ts';
import { settingsLogEvents } from '@exposemcp/hub/settings/settings-constants.ts';
import { integrationErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import type { Logger } from 'pino';

export interface IntegrationServiceOptions {
  integrations: Integrations;
  loginProvider: Pick<ActiveLoginProvider, 'update'>;
  addresses: PublicAddresses;
  logDelivery: LogDelivery;
  logger: Logger;
}

/** Changes integration settings. New values are tested before they are saved (BE-11). */
export class IntegrationService {
  private readonly options: IntegrationServiceOptions;

  constructor(options: IntegrationServiceOptions) {
    this.options = options;
  }

  /** Describes all supported integrations, including those not configured. */
  list(): Promise<IntegrationDescription[]> {
    return Promise.all(integrationNames.map((name) => this.get(name)));
  }

  /** Returns the owner-facing integration state without disclosing the full secret. */
  get(name: IntegrationName): Promise<IntegrationDescription> {
    return this.options.integrations.describe(name);
  }

  /** Tests settings before saving them, then applies integration changes and reconciles addresses for Cloudflare. */
  async save<Name extends IntegrationName>(
    name: Name,
    settings: IntegrationSettings<Name>,
    onSaved?: () => void,
  ): Promise<IntegrationDescription> {
    const { integrations, loginProvider, addresses, logger } = this.options;
    const provider = providerNames.safeParse(name);
    if (provider.success) {
      await loginProvider.update(provider.data, settings);
    } else {
      if (name === 'cloudflare') {
        await addresses.testCloudflare(settings as IntegrationSettings<'cloudflare'>);
      } else {
        await this.testLoki(settings as IntegrationSettings<'loki'>);
      }

      await integrations.save(name, settings);
    }

    onSaved?.();
    await this.apply(name);
    logger.info(
      { event: settingsLogEvents.integrationSaved.event, integration: name },
      settingsLogEvents.integrationSaved.message,
    );

    if (name === 'cloudflare') {
      await addresses.updateOrFail();
    }

    return this.get(name);
  }

  /** Removes a configured integration and applies the change, or throws if it was not configured. */
  async delete(name: IntegrationName, onSaved?: () => void): Promise<void> {
    const { integrations, logger } = this.options;
    if (!(await integrations.delete(name))) {
      throw integrationErrors.notConfigured(name);
    }
    onSaved?.();
    await this.apply(name);
    logger.info(
      { event: settingsLogEvents.integrationDeleted.event, integration: name },
      settingsLogEvents.integrationDeleted.message,
    );
  }

  /** Only log delivery must restart after a settings change. */
  private async apply(name: IntegrationName): Promise<void> {
    if (name === 'loki') {
      await this.options.logDelivery.start();
    }
  }

  /** Tests Loki connectivity and reports a rejected configuration as an integration error. */
  private async testLoki(settings: IntegrationSettings<'loki'>): Promise<void> {
    try {
      await testLoki(toLokiConfig(settings));
    } catch (error) {
      this.options.logger.warn(
        { event: settingsLogEvents.lokiTestFailed.event, integration: 'loki', error },
        settingsLogEvents.lokiTestFailed.message,
      );
      const reason = error instanceof Error ? error.message : String(error);
      throw integrationErrors.lokiRejectedSettings(reason);
    }
  }
}
