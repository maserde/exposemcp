import { rename, writeFile } from 'node:fs/promises';
import type { ExternalResourceType } from '@exposemcp/hub/db/database.ts';
import type { ActiveLoginProvider } from '@exposemcp/hub/integrations/active-login-provider.ts';
import { CloudflareApi, type Zone } from '@exposemcp/hub/integrations/cloudflare/cloudflare-api.ts';
import type { ExternalResources } from '@exposemcp/hub/integrations/external-resource.ts';
import type { WorkOsConnection } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import { oauthResources, redirectUris } from '@exposemcp/hub/integrations/workos/workos-resources.ts';
import { CALLBACK_PATH } from '@exposemcp/hub/modules/login/login-constants.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import type { IntegrationSettings, Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { settingsLogEvents } from '@exposemcp/hub/settings/settings-constants.ts';
import { integrationErrors, setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import type { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { fileSystemModes } from '@exposemcp/shared';
import type { WorkOS } from '@workos-inc/node';
import type { Logger } from 'pino';
import type { ExternalResourceRepository, SavedResource } from './external-resource-repository.ts';
import { externalResourcesLogEvents, TUNNEL_SETTING } from './external-resources-constants.ts';
import { externalResourceErrors } from './external-resources-errors.ts';
import { ResourceKeeper, type ResourceResult, type ResourceStatus, type WantedResource } from './resource-keeper.ts';

interface PublicAddressUpdate {
  hostname?: string | null;
  repair?: boolean;
}

interface HostedResource extends Resource {
  hostname: string;
}

export interface PublicAddressState {
  type: ExternalResourceType;
  name: string;
  status: ResourceStatus | 'not_needed' | 'unknown';
  /** Why the status is not known, or why a step failed. */
  error: string | null;
}

/** The part of the MCP list that decides which addresses are needed. */
export interface McpHostnames {
  list(): Promise<{ exposed: boolean; hostname: string | null }[]>;
}

/** The part of the MCP tool groups that decides which addresses are needed (BE-100). */
export interface GroupLinkHostnames {
  listEnabledHostnames(): Promise<string[]>;
}

export interface PublicAddressesOptions {
  saved: ExternalResourceRepository;
  settings: SettingsRepository;
  hubSettings: HubSettingsStore;
  integrations: Integrations;
  mcps: McpHostnames;
  groups: GroupLinkHostnames;
  workos: WorkOsConnection;
  loginProvider: Pick<ActiveLoginProvider, 'managesRedirect'>;
  tunnelTokenFile: string;
  logger: Logger;
  /** Another address of the Cloudflare API. Only used in tests. */
  cloudflareUrl?: string | undefined;
}

type Resource = Pick<WantedResource, 'type' | 'name'>;

interface TunnelVisit {
  current: Tunnel | null;
  states: PublicAddressState[];
}

interface Tunnel {
  name: string;
  id: string | null;
  /** Resolves the Cloudflare zone for a hostname and reuses the lookup within this address operation. */
  zoneOf: (hostname: string) => Promise<Zone>;
  api: CloudflareApi;
  accountId: string;
}

/**
 * Makes the Hub, every exposed MCP and every enabled MCP group link reachable: tunnel, DNS records, and the
 * addresses that WorkOS must know (BE-18, BE-100).
 * Without the Cloudflare integration, the owner manages the tunnel and the DNS records.
 */
export class PublicAddresses {
  private readonly options: PublicAddressesOptions;
  private readonly keeper: ResourceKeeper;
  /** Changes run one after another, so two of them never create the same resource. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: PublicAddressesOptions) {
    this.options = options;
    this.keeper = new ResourceKeeper(options.saved, options.logger);
  }

  /** Tests new Cloudflare settings before they are saved (BE-11). */
  async testCloudflare({ apiToken }: IntegrationSettings<'cloudflare'>): Promise<void> {
    const settings = await this.options.hubSettings.find();
    if (!settings) {
      throw setupNeededErrors.publicAddressRequired();
    }
    const { hostname } = new URL(settings.publicUrl);
    try {
      const api = this.cloudflare(apiToken);
      const zone = await findZone(api, hostname);
      await needs('Account, Cloudflare One Connector: cloudflared, Edit', api.tunnels(zone.accountId).find('test'));
      await needs('Zone, DNS, Edit', api.dnsRecords(zone, 'test').find(hostname));
    } catch (error) {
      this.options.logger.warn(
        { event: settingsLogEvents.cloudflareTestFailed.event, integration: 'cloudflare', error },
        settingsLogEvents.cloudflareTestFailed.message,
      );
      throw integrationErrors.cloudflareRejectedSettings(messageOf(error));
    }
  }

  /** Compares everything with Cloudflare and WorkOS. Changes nothing. */
  check(): Promise<PublicAddressState[]> {
    return this.inOrder(async () => {
      const tunnel = await this.visitTunnel(false, (wanted) => this.keeper.check(wanted));
      const wanted = await this.wanted();
      const states = [...tunnel.states];
      for (const resource of wanted) {
        states.push(...(await this.visit(resource, tunnel.current, (found) => this.keeper.check(found))));
      }
      const notNeeded = await this.notNeeded(wanted);
      return [...states, ...notNeeded.map((saved) => toState(saved, 'not_needed'))];
    });
  }

  /** Reconciles public addresses, optionally limiting creation by hostname and repairing resources changed outside the Hub. */
  update({ hostname, repair = false }: PublicAddressUpdate = {}): Promise<PublicAddressState[]> {
    return this.inOrder(async (): Promise<PublicAddressState[]> => {
      const tunnel = await this.visitTunnel(true, async (wanted, { api, accountId }) => {
        const result = await this.keeper.ensure(wanted, { repair });
        if (result.status === 'ok') {
          await this.saveToken(await api.tunnelToken(accountId, result.id!));
        }
        return result;
      });
      const states = [...tunnel.states];
      if (states.some(({ status }) => status !== 'ok')) {
        // Without the tunnel, a DNS record would point to nothing.
        return states;
      }
      const wanted = await this.wanted();
      const now = hostname === undefined ? wanted : wanted.filter((resource) => resource.hostname === hostname);
      for (const resource of now) {
        states.push(...(await this.visit(resource, tunnel.current, (found) => this.keeper.ensure(found, { repair }))));
      }
      for (const saved of await this.notNeeded(wanted)) {
        try {
          const api =
            saved.type === 'oauth_resource'
              ? oauthResources(() => this.options.workos.sdk())
              : await this.api(saved, tunnel.current);
          if (api) {
            await this.keeper.remove({ type: saved.type, name: saved.name, api });
          } else {
            states.push({ ...toState(saved, 'not_needed'), error: 'The Cloudflare integration is not set up.' });
          }
        } catch (error) {
          states.push(this.failed(saved, error));
        }
      }
      return states;
    });
  }

  /** After a change of the owner. The change itself is saved already, so the same command can run again. */
  async updateOrFail(hostname?: string | null): Promise<void> {
    const states = await this.update(hostname === undefined ? {} : { hostname });
    const open = states.filter(({ status }) => status !== 'ok' && status !== 'external');
    if (open.length > 0) {
      const steps = open.map(({ type, name, status, error }) => `${type} ${name}: ${error ?? status}`).join('; ');
      throw externalResourceErrors.publicAddressIncomplete(steps);
    }
  }

  /** Runs the tunnel step before DNS, which needs the resulting tunnel ID. */
  private async visitTunnel(
    saveMissingName: boolean,
    run: (wanted: WantedResource, tunnel: Tunnel) => Promise<ResourceResult>,
  ): Promise<TunnelVisit> {
    let name = 'Cloudflare';
    try {
      const current = await this.findTunnel(saveMissingName);
      if (!current) {
        return { current, states: [] };
      }
      name = current.name;
      const { status, id } = await run({ type: 'tunnel', name, api: current.api.tunnels(current.accountId) }, current);
      current.id = id;
      return { current, states: [toState({ type: 'tunnel', name }, status)] };
    } catch (error) {
      return { current: null, states: [this.failed({ type: 'tunnel', name }, error)] };
    }
  }

  /** Returns no state when the owner manages this kind of resource. */
  private async visit(
    { type, name }: Resource,
    tunnel: Tunnel | null,
    run: (wanted: WantedResource) => Promise<ResourceResult>,
  ): Promise<PublicAddressState[]> {
    try {
      const api = await this.api({ type, name }, tunnel);
      return api ? [toState({ type, name }, (await run({ type, name, api })).status)] : [];
    } catch (error) {
      return [this.failed({ type, name }, error)];
    }
  }

  /** The Hub address first: without it, nothing else works. Then the exposed MCPs and the enabled group links. */
  private async wanted(): Promise<HostedResource[]> {
    const settings = await this.options.hubSettings.find();
    if (!settings) {
      return [];
    }

    const exposed = (await this.options.mcps.list()).filter((mcp) => mcp.exposed && mcp.hostname);
    const linkHostnames = await this.options.groups.listEnabledHostnames();
    const hubHostname = new URL(settings.publicUrl).hostname;

    return [
      { type: 'dns_record', name: hubHostname, hostname: hubHostname },
      ...((await this.options.loginProvider.managesRedirect())
        ? [{ type: 'redirect_uri' as const, name: `${settings.publicUrl}${CALLBACK_PATH}`, hostname: hubHostname }]
        : []),
      ...exposed.map(({ hostname }) => ({ type: 'dns_record' as const, name: hostname!, hostname: hostname! })),
      ...linkHostnames.map((hostname) => ({ type: 'dns_record' as const, name: hostname, hostname })),
    ];
  }

  /** Finds unneeded resources in saved inventory order, without including the shared tunnel. */
  private async notNeeded(wanted: Resource[]): Promise<SavedResource[]> {
    const wantedKeys = new Set(wanted.map(({ type, name }) => `${type}:${name}`));
    return (await this.options.saved.list()).filter(
      ({ type, name }) => type !== 'tunnel' && !wantedKeys.has(`${type}:${name}`),
    );
  }

  /** Null when the owner manages this kind of resource. */
  private async api({ type, name }: Resource, tunnel: Tunnel | null): Promise<ExternalResources | null> {
    /** Loads the WorkOS SDK when an external resource operation needs it. */
    const sdk = (): Promise<WorkOS> => this.options.workos.sdk();
    if (type === 'redirect_uri') {
      return redirectUris(sdk);
    }
    if (!tunnel) {
      return null;
    }
    return tunnel.api.dnsRecords(await tunnel.zoneOf(name), tunnel.id ?? 'no-tunnel');
  }

  /** A read can show a prospective tunnel, but only a mutation saves its name as durable intent. */
  private async findTunnel(saveMissingName: boolean): Promise<Tunnel | null> {
    const { integrations, hubSettings, settings } = this.options;
    const cloudflare = await integrations.find('cloudflare');
    const hub = await hubSettings.find();
    if (!cloudflare || !hub) {
      return null;
    }
    const { hostname } = new URL(hub.publicUrl);
    const api = this.cloudflare(cloudflare.apiToken);
    const zones = new Map<string, Zone>();
    const zoneOf = async (name: string): Promise<Zone> => {
      const zone = zones.get(name) ?? (await findZone(api, name));
      zones.set(name, zone);
      return zone;
    };
    const { accountId } = await zoneOf(hostname);
    let saved = (await settings.find(TUNNEL_SETTING)) as { name: string } | null;
    if (!saved) {
      saved = { name: `exposemcp-${crypto.randomUUID()}` };
      if (saveMissingName) {
        await settings.save(TUNNEL_SETTING, saved);
      }
    }
    return { name: saved.name, id: null, zoneOf, api, accountId };
  }

  /** Creates a Cloudflare client with the configured endpoint override, if any. */
  private cloudflare(apiToken: string): CloudflareApi {
    const { cloudflareUrl } = this.options;
    return new CloudflareApi({ apiToken, ...(cloudflareUrl && { baseUrl: cloudflareUrl }) });
  }

  /** The container of the tunnel reads this file. It never sees a file that is only half written. */
  private async saveToken(token: string): Promise<void> {
    const file = this.options.tunnelTokenFile;
    await writeFile(`${file}.new`, token, { mode: fileSystemModes.ownerOnlyFileMode });
    await rename(`${file}.new`, file);
  }

  /** Logs the integration failure and returns an unknown status for the affected public address. */
  private failed({ type, name }: Resource, error: unknown): PublicAddressState {
    this.options.logger.error(
      { event: externalResourcesLogEvents.externalResourceFailed.event, type, name, error },
      externalResourcesLogEvents.externalResourceFailed.message,
    );
    return { type, name, status: 'unknown', error: messageOf(error) };
  }

  /** Runs address operations in sequence without letting one failure block the next operation. */
  private inOrder<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }
}

/** Builds a public address state without an error message. */
function toState({ type, name }: Resource, status: PublicAddressState['status']): PublicAddressState {
  return { type, name, status, error: null };
}

/** Cloudflare only says "Authentication error" when a permission is missing. */
async function needs(permission: string, request: Promise<unknown>): Promise<void> {
  try {
    await request;
  } catch (cause) {
    if ((cause as { status?: unknown }).status !== 403) {
      throw cause;
    }
    throw externalResourceErrors.tokenPermissionRequired(permission, cause);
  }
}

/** Returns the Cloudflare zone for a hostname or throws if no zone is visible. */
async function findZone(api: CloudflareApi, hostname: string): Promise<Zone> {
  const zone = await api.findZone(hostname);
  if (!zone) {
    throw externalResourceErrors.zoneNotVisible(hostname);
  }
  return zone;
}

/** Returns an error's message or the string representation of another thrown value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
