import { CloudflareApi, type Zone } from '@exposemcp/hub/integrations/cloudflare/cloudflare-api.ts';
import Cloudflare from 'cloudflare';
import { type DevSettings, type DevState, devAddresses, saveState } from './settings.ts';

const KEYCLOAK_TUNNEL = 'exposemcp-dev-auth';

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

/** Deletes both tunnels and every DNS record that points to them. Records of other tunnels cannot match. */
export async function cleanCloudflare(settings: DevSettings, state: DevState): Promise<void> {
  const api = new CloudflareApi({ apiToken: settings.DEV_CLOUDFLARE_API_TOKEN });
  const zone = await findZone(api, settings.DEV_DOMAIN);
  const tunnels = api.tunnels(zone.accountId);
  const { records } = new Cloudflare({ apiToken: settings.DEV_CLOUDFLARE_API_TOKEN }).dns;

  const hubTunnel = state.hubTunnelName ? await tunnels.find(state.hubTunnelName) : null;
  const tunnelIds = [hubTunnel?.id, state.keycloakTunnel?.id].filter((id) => id !== undefined);

  for (const tunnelId of tunnelIds) {
    const target = `${tunnelId}.cfargotunnel.com`;
    const found: { id: string; name: string }[] = [];
    for await (const { id, name, type, content } of records.list({ zone_id: zone.id, content: { exact: target } })) {
      if (type === 'CNAME' && content === target) {
        found.push({ id, name });
      }
    }

    for (const { id, name } of found) {
      await records.delete(id, { zone_id: zone.id });
      console.log(`Deleted the DNS record ${name}.`);
    }

    await tunnels.delete(tunnelId);
    console.log(`Deleted the tunnel ${tunnelId}.`);
  }

  delete state.hubTunnelName;
  delete state.keycloakTunnel;
  saveState(state);
}
