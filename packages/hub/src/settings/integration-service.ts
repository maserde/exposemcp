import type { Logger } from 'pino';
import type { PublicAddresses } from '../external-resources/public-addresses.ts';
import { HttpProblem } from '../http/problem.ts';
import type { LogDelivery } from '../loki/log-delivery.ts';
import { toLokiConfig } from '../loki/log-delivery.ts';
import { testLoki } from '../loki/loki-sender.ts';
import type { WorkOsConnection } from '../workos/workos-connection.ts';
import { type IntegrationName, type IntegrationSettings, type Integrations, integrationNames } from './integrations.ts';

export interface IntegrationServiceOptions {
  integrations: Integrations;
  workos: WorkOsConnection;
  addresses: PublicAddresses;
  logDelivery: LogDelivery;
  logger: Logger;
}

/** Changes integration settings. New values are tested before they are saved (BE-11). */
export class IntegrationService {
  readonly #options: IntegrationServiceOptions;

  constructor(options: IntegrationServiceOptions) {
    this.#options = options;
  }

  list() {
    return Promise.all(integrationNames.map((name) => this.get(name)));
  }

  get(name: IntegrationName) {
    return this.#options.integrations.describe(name);
  }

  async save<Name extends IntegrationName>(name: Name, settings: IntegrationSettings<Name>) {
    const { integrations, workos, addresses, logger } = this.#options;
    if (name === 'workos') {
      await workos.test(settings as IntegrationSettings<'workos'>);
    } else if (name === 'cloudflare') {
      await addresses.testCloudflare(settings as IntegrationSettings<'cloudflare'>);
    } else {
      await this.#testLoki(settings as IntegrationSettings<'loki'>);
    }
    await integrations.save(name, settings);
    await this.#apply(name);
    logger.info({ event: 'integration_saved', integration: name }, 'Saved the settings of an integration');
    if (name === 'cloudflare') {
      await addresses.updateOrFail();
    }
    return this.get(name);
  }

  async delete(name: IntegrationName): Promise<void> {
    const { integrations, logger } = this.#options;
    if (!(await integrations.delete(name))) {
      throw new HttpProblem(404, 'integration_not_configured', `The integration "${name}" is not set up.`);
    }
    await this.#apply(name);
    logger.info({ event: 'integration_deleted', integration: name }, 'Deleted the settings of an integration');
  }

  /** The WorkOS connection reads its settings on every use. Only the log delivery must start again. */
  async #apply(name: IntegrationName): Promise<void> {
    if (name === 'loki') {
      await this.#options.logDelivery.start();
    }
  }

  async #testLoki(settings: IntegrationSettings<'loki'>): Promise<void> {
    try {
      await testLoki(toLokiConfig(settings));
    } catch (error) {
      this.#options.logger.warn(
        { event: 'integration_test_failed', integration: 'loki', error },
        'The Loki settings do not work',
      );
      const reason = error instanceof Error ? error.message : String(error);
      throw new HttpProblem(422, 'integration_test_failed', `Loki did not accept these settings: ${reason}`);
    }
  }
}
