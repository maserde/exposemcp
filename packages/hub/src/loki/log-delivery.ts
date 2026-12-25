import { LogFollower } from '@mcp-platform/shared';
import type { Encryption } from '../settings/encryption.ts';
import type { IntegrationSettings, Integrations } from '../settings/integrations.ts';
import type { LokiConfig } from './loki-push.ts';
import { createLokiSender } from './loki-sender.ts';

export interface LogDeliveryOptions {
  dir: string;
  checkpointFile: string;
  integrations: Integrations;
  encryption: Encryption;
}

/** Sends the daily files to Loki while the Loki integration is set up (BE-42). */
export class LogDelivery {
  readonly #options: LogDeliveryOptions;
  #follower: LogFollower | undefined;

  constructor(options: LogDeliveryOptions) {
    this.#options = options;
  }

  /** Starts with the current settings. Call it again after they changed. */
  async start(): Promise<void> {
    await this.close();
    const { dir, checkpointFile, integrations, encryption } = this.#options;
    const settings = await integrations.find('loki');
    if (!settings) {
      return;
    }
    this.#follower = new LogFollower({
      dir,
      types: ['app', 'audit', 'audit-inputs', 'relay'],
      checkpointFile,
      send: createLokiSender(toLokiConfig(settings), { decrypt: (text) => encryption.decrypt(text) }),
    });
    this.#follower.start();
  }

  async close(): Promise<void> {
    await this.#follower?.close();
    this.#follower = undefined;
  }
}

export function toLokiConfig({ url, username, password, tenantId }: IntegrationSettings<'loki'>): LokiConfig {
  return {
    url,
    ...(username !== null && { username }),
    ...(password !== null && { password }),
    ...(tenantId !== null && { tenantId }),
  };
}
