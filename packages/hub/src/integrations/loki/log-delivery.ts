import type { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import type { IntegrationSettings, Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { LogFollower } from '@exposemcp/shared';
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
  private readonly options: LogDeliveryOptions;
  private follower: LogFollower | undefined;
  private pending: Promise<void> = Promise.resolve();

  constructor(options: LogDeliveryOptions) {
    this.options = options;
  }

  /** Replaces the current follower using the saved settings read in queue order. */
  start(): Promise<void> {
    return this.enqueue(async (): Promise<void> => {
      await this.stopFollower();
      const { dir, checkpointFile, integrations, encryption } = this.options;
      const settings = await integrations.find('loki');
      if (!settings) {
        return;
      }
      this.follower = new LogFollower({
        dir,
        types: ['app', 'audit', 'audit-inputs'],
        checkpointFile,
        send: createLokiSender(toLokiConfig(settings), {
          /** Decrypts stored tool inputs before Loki delivery. */
          decrypt: (text: string): Promise<string> => encryption.decrypt(text),
        }),
      });
      this.follower.start();
    });
  }

  /** Stops delivery after all earlier lifecycle calls have settled. */
  close(): Promise<void> {
    return this.enqueue((): Promise<void> => this.stopFollower());
  }

  /** Serializes changes without passing one caller's failure to the next caller. */
  private enqueue(change: () => Promise<void>): Promise<void> {
    const result = this.pending.then(change);
    this.pending = result.catch((): void => {});
    return result;
  }

  /** Waits for the current follower to finish any checkpoint before releasing it. */
  private async stopFollower(): Promise<void> {
    await this.follower?.close();
    this.follower = undefined;
  }
}

/** Converts saved Loki settings into a sender configuration without optional fields set to null. */
export function toLokiConfig({ url, username, password, tenantId }: IntegrationSettings<'loki'>): LokiConfig {
  return {
    url,
    ...(username !== null && { username }),
    ...(password !== null && { password }),
    ...(tenantId !== null && { tenantId }),
  };
}
