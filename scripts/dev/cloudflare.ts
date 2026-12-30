import { CloudflareApi, type Zone } from '@exposemcp/hub/integrations/cloudflare/cloudflare-api.ts';
import Cloudflare from 'cloudflare';
import { type DevSettings, type DevState, devAddresses, saveState } from './settings.ts';

const KEYCLOAK_TUNNEL = 'exposemcp-dev-auth';

interface DnsRecord {
  id: string;
  name: string;
}

interface ZoneAccess {
  api: CloudflareApi;
  client: Cloudflare;
  zone: Zone;
}

/** Finds the zone of the domain, or explains what the token cannot see. */
async function findZone(api: CloudflareApi, domain: string): Promise<Zone> {
  const zone = await api.findZone(domain);
  if (!zone) {
    throw new Error(
      `The Cloudflare token cannot see the domain ${domain}. Check DEV_DOMAIN and the token's permissions.`,
    );
  }

  return zone;
}

/** Creates the tunnel and the DNS record of Keycloak. It never changes a tunnel or record that exists already. */
export async function prepareKeycloakTunnel(settings: DevSettings, state: DevState): Promise<void> {
  const api = new CloudflareApi({ apiToken: settings.DEV_CLOUDFLARE_API_TOKEN });
  const zone = await findZone(api, settings.DEV_DOMAIN);
  const tunnels = api.tunnels(zone.accountId);

  if (!state.keycloakTunnel) {
    if (await tunnels.find(KEYCLOAK_TUNNEL)) {
      throw new Error(`Cloudflare already has a tunnel named ${KEYCLOAK_TUNNEL}. Delete it there, then try again.`);
    }

    const id = await tunnels.create(KEYCLOAK_TUNNEL);
    state.keycloakTunnel = { id, token: '' };
    saveState(state);
  }

  const { id } = state.keycloakTunnel;
  state.keycloakTunnel.token = await api.tunnelToken(zone.accountId, id);
  saveState(state);

  const { keycloakHost } = devAddresses(settings.DEV_DOMAIN);
  const records = api.dnsRecords(zone, id);
  const record = await records.find(keycloakHost);
  if (record && !record.matches) {
    throw new Error(`${keycloakHost} already has another DNS record. Delete it at Cloudflare, then try again.`);
  }

  if (!record) {
    await records.create(keycloakHost);
  }
}

/** Finds the DNS records that point to one tunnel. Records of other tunnels cannot match. */
async function findTunnelRecords(client: Cloudflare, zoneId: string, tunnelId: string): Promise<DnsRecord[]> {
  const target = `${tunnelId}.cfargotunnel.com`;
  const found: DnsRecord[] = [];
  for await (const { id, name, type, content } of client.dns.records.list({ zone_id: zoneId, type: 'CNAME' })) {
    if (type === 'CNAME' && content === target) {
      found.push({ id, name });
    }
  }

  return found;
}

/**
 * Deletes one tunnel and its DNS records. The tunnel is the only link to the records, so it stays when one of the known
 * hostnames still points to it. Cloudflare once returned no records for a tunnel that had three.
 */
export async function deleteTunnel(access: ZoneAccess, tunnelId: string, hostnames: string[]): Promise<void> {
  const { api, client, zone } = access;
  for (const { id, name } of await findTunnelRecords(client, zone.id, tunnelId)) {
    await client.dns.records.delete(id, { zone_id: zone.id });
    console.log(`Deleted the DNS record ${name}.`);
  }

  const records = api.dnsRecords(zone, tunnelId);
  for (const hostname of hostnames) {
    if ((await records.find(hostname))?.matches) {
      throw new Error(`Cloudflare still has the DNS record ${hostname}. Run "make clean" again.`);
    }
  }

  await api.tunnels(zone.accountId).delete(tunnelId);
  console.log(`Deleted the tunnel ${tunnelId}.`);
}

/** Deletes both tunnels with their DNS records, and forgets each one only after that. */
export async function cleanCloudflare(settings: DevSettings, state: DevState): Promise<void> {
  const apiToken = settings.DEV_CLOUDFLARE_API_TOKEN;
  const api = new CloudflareApi({ apiToken });
  const zone = await findZone(api, settings.DEV_DOMAIN);
  const access = { api, client: new Cloudflare({ apiToken }), zone };
  const { hubHost, mcpHosts, keycloakHost } = devAddresses(settings.DEV_DOMAIN);

  if (state.hubTunnelName) {
    const hubTunnel = await api.tunnels(zone.accountId).find(state.hubTunnelName);
    if (hubTunnel) {
      await deleteTunnel(access, hubTunnel.id, [hubHost, ...mcpHosts]);
    }
    delete state.hubTunnelName;
    saveState(state);
  }

  if (state.keycloakTunnel) {
    await deleteTunnel(access, state.keycloakTunnel.id, [keycloakHost]);
    delete state.keycloakTunnel;
    saveState(state);
  }
}
