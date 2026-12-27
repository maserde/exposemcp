import Cloudflare, { NotFoundError } from 'cloudflare';
import type { ExternalResources, FoundResource } from '../../modules/external-resources/external-resource.ts';
import { CLOUDFLARE_MAX_RETRIES, CLOUDFLARE_TIMEOUT_MS, NO_RETRIES, TUNNEL_SERVICE } from './cloudflare-constants.ts';
import { cloudflareErrors } from './cloudflare-errors.ts';

export interface CloudflareApiOptions {
  apiToken: string;
  /** Only used in tests. */
  baseUrl?: string;
}

export interface Zone {
  id: string;
  name: string;
  accountId: string;
}

/** Finds Cloudflare zones and manages tunnels and DNS records for Hub public addresses. */
export class CloudflareApi {
  private readonly client: Cloudflare;

  constructor(options: CloudflareApiOptions) {
    this.client = new Cloudflare({
      apiToken: options.apiToken,
      baseURL: options.baseUrl ?? null,
      apiEmail: null,
      apiKey: null,
      userServiceKey: null,
      timeout: CLOUDFLARE_TIMEOUT_MS,
      maxRetries: CLOUDFLARE_MAX_RETRIES,
      logLevel: 'off',
    });
  }

  /** Finds the most specific visible zone for the hostname. */
  async findZone(hostname: string): Promise<Zone | null> {
    const labels = hostname.split('.');
    for (let offset = 0; offset < labels.length - 1; offset++) {
      const name = labels.slice(offset).join('.');
      let found: Zone | null = null;
      for await (const zone of this.client.zones.list({ name })) {
        if (zone.name === name && found === null) {
          found = { id: zone.id, name: zone.name, accountId: requireId(zone.account.id, 'zone account') };
        }
      }
      if (found) {
        return found;
      }
    }
    return null;
  }

  /** Manages Cloudflare Tunnel resources in one account. */
  tunnels(accountId: string): ExternalResources {
    const tunnels = this.client.zeroTrust.tunnels.cloudflared;
    const account = { account_id: accountId };
    /** Configures one catch-all tunnel rule because the Hub routes requests by hostname. */
    const configure = async (id: string): Promise<void> => {
      await tunnels.configurations.update(id, {
        ...account,
        // @ts-expect-error SDK 7.5.0 requires a hostname, but the catch-all rule must omit it.
        config: { ingress: [{ service: TUNNEL_SERVICE }] },
      });
    };
    return {
      async find(name: string): Promise<FoundResource | null> {
        let id: string | null = null;
        for await (const tunnel of tunnels.list({ ...account, name, is_deleted: false })) {
          if (id === null && tunnel.name === name && tunnel.deleted_at == null) {
            id = requireId(tunnel.id, 'tunnel');
          }
        }
        if (id === null) {
          return null;
        }
        try {
          const result = await tunnels.configurations.get(id, account);
          const [rule, ...others] = result?.config?.ingress ?? [];
          const matches = rule?.service === TUNNEL_SERVICE && !rule.hostname && !rule.path && others.length === 0;
          return { id, name, matches };
        } catch (error) {
          if (error instanceof NotFoundError) {
            return { id, name, matches: false };
          }
          throw error;
        }
      },
      async create(name: string): Promise<string> {
        const tunnel = await tunnels.create({ ...account, name, config_src: 'cloudflare' }, NO_RETRIES);
        const id = requireId(tunnel.id, 'tunnel');
        await configure(id);
        return id;
      },
      restore: configure,
      delete: (id: string): Promise<void> => deleteIfPresent(() => tunnels.delete(id, account)),
    };
  }

  /** Manages DNS hostnames that point to one tunnel. */
  dnsRecords(zone: Zone, tunnelId: string): ExternalResources {
    const records = this.client.dns.records;
    const scope = { zone_id: zone.id };
    const content = `${tunnelId}.cfargotunnel.com`;
    return {
      async find(name: string): Promise<FoundResource | null> {
        let matching: FoundResource | null = null;
        let foreign: FoundResource | null = null;
        for await (const record of records.list({ ...scope, name: { exact: name } })) {
          if (record.name !== name || (record.type !== 'A' && record.type !== 'AAAA' && record.type !== 'CNAME')) {
            continue;
          }
          if (record.type === 'CNAME' && record.content === content && record.proxied === true) {
            matching ??= { id: record.id, name, matches: true };
          } else {
            foreign ??= { id: record.id, name, matches: false };
          }
        }
        return foreign ?? matching;
      },
      async create(name: string): Promise<string> {
        const record = await records.create(
          {
            ...scope,
            type: 'CNAME',
            name,
            content,
            proxied: true,
            ttl: 1,
            comment: 'Created by ExposeMCP',
          },
          NO_RETRIES,
        );
        return record.id;
      },
      delete: (id: string): Promise<void> => deleteIfPresent(() => records.delete(id, scope)),
    };
  }

  /** Reads the token used by cloudflared to connect the tunnel. */
  async tunnelToken(accountId: string, tunnelId: string): Promise<string> {
    return this.client.zeroTrust.tunnels.cloudflared.token.get(tunnelId, { account_id: accountId });
  }
}

/** Fails if Cloudflare omits an ID required by the adapter contract. */
function requireId(id: string | undefined, resource: string): string {
  if (!id) {
    throw cloudflareErrors.missingResourceId(resource);
  }
  return id;
}

/** Makes deletion idempotent without hiding other Cloudflare errors. */
async function deleteIfPresent(remove: () => PromiseLike<unknown>): Promise<void> {
  try {
    await remove();
  } catch (error) {
    if (!(error instanceof NotFoundError)) {
      throw error;
    }
  }
}
