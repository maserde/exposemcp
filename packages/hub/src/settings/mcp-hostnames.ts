import type { HubSettingsStore } from './hub-settings.ts';
import { addressErrors, setupNeededErrors } from './settings-errors.ts';
import type { SettingsRepository } from './settings-repository.ts';

/** Coordinates hostname reservations across two tables in the single Hub process. */
export class McpHostnames {
  private readonly settings: SettingsRepository;
  private readonly hub: Pick<HubSettingsStore, 'find'>;
  private pending = Promise.resolve();

  /** Uses one settings source for MCP and group addresses. */
  constructor(settings: SettingsRepository, hub: Pick<HubSettingsStore, 'find'>) {
    this.settings = settings;
    this.hub = hub;
  }

  /** Serializes the read, check and save, returning failures only to the caller that caused them. */
  async run<T>(save: () => Promise<T>): Promise<T> {
    const previous = this.pending;
    const next = Promise.withResolvers<void>();
    this.pending = next.promise;

    await previous;

    try {
      return await save();
    } finally {
      next.resolve();
    }
  }

  /** Requires the configured Hub hostname for generated addresses and link activation. */
  async hubHostname(): Promise<string> {
    const settings = await this.hub.find();
    if (!settings) {
      throw setupNeededErrors.publicAddressOrHostnameRequired();
    }

    return new URL(settings.publicUrl).hostname;
  }

  /** Keeps a saved address for the same slug even if the Hub has moved to another domain. */
  matchesSlug(hostname: string, slug: string): boolean {
    return hostname.split('.')[0] === this.addressLabel(slug);
  }

  /** Applies the same domain rule to an MCP name or a group slug. */
  defaultHostname(name: string, hubHostname: string): string {
    return `${this.addressLabel(name)}.${hubHostname.split('.').slice(1).join('.')}`;
  }

  /** Builds the first DNS label for both kinds of MCP address. */
  private addressLabel(name: string): string {
    return `mcp-${name}`;
  }

  /** Checks a new reservation against the Hub, hidden MCPs and disabled links. */
  async checkHostname(hostname: string, current: string | null, hubHostname?: string): Promise<void> {
    if (hubHostname === undefined) {
      const settings = await this.hub.find();
      if (settings) {
        hubHostname = new URL(settings.publicUrl).hostname;
      }
    }

    const needsReservation = hostname !== current;
    if (hostname === hubHostname || (needsReservation && (await this.settings.hostnameReserved(hostname)))) {
      throw addressErrors.hostnameTaken(hostname);
    }
  }
}
