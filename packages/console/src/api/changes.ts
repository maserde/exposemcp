import type { Client as HubClient } from '@exposemcp/console/api/generated/client/index.ts';
import * as api from '@exposemcp/console/api/generated/sdk.gen.ts';
import type {
  PatchApiV1ClientsByCredentialIdData,
  PutApiV1IntegrationsCloudflareData,
  PutApiV1IntegrationsKeycloakData,
  PutApiV1IntegrationsLokiData,
  PutApiV1IntegrationsOidcData,
  PutApiV1IntegrationsWorkosData,
  PutApiV1McpsByMcpIdConfigurationData,
} from '@exposemcp/console/api/generated/types.gen.ts';
import type { Changes, Invitation } from '@exposemcp/console/data/changes.ts';
import { db } from '@exposemcp/console/data/store.ts';
import type { Config, Integration, Pair } from '@exposemcp/console/data/types.ts';
import { type EncryptedSecret, encryptMcpSecret } from '@exposemcp/shared';
import { dataOf } from './load.ts';

type Entry = PutApiV1McpsByMcpIdConfigurationData['body']['configuration'];
type CredentialChange = PatchApiV1ClientsByCredentialIdData['body'];

/** Turns rows of names and values into a record. */
const toRecord = (pairs: Pair[]): Record<string, string> =>
  Object.fromEntries(pairs.map(({ name, value }) => [name, value]));

/** Prepares a configuration for the API. */
export function toEntry(config: Config): Entry {
  if (config.kind === 'url') {
    return { url: config.url, type: config.type, headers: toRecord(config.headers) };
  }

  return { command: config.command, args: config.args, env: toRecord(config.env) };
}

/** Encrypts the typed values for one Relay and one address, so the Hub cannot read them (BE-80). */
async function encryptSecrets(
  client: HubClient,
  { relayId, name: mcp }: { relayId: string; name: string },
  config: Config,
  secrets: Record<string, string>,
): Promise<EncryptedSecret[] | undefined> {
  const values = Object.entries(secrets).filter(([, value]) => value);
  if (!values.length) {
    return undefined;
  }
  // The key changes when the Relay starts again, so each change reads it.
  const { encryptionKey } = await dataOf(api.getApiV1RelaysByRelayId({ client, path: { relayId } }));
  if (!encryptionKey) {
    throw new Error('The Relay sent no key for secrets. Check that it is online and up to date, then try again.');
  }
  const address = config.kind === 'url' ? config.url : null;

  return Promise.all(
    values.map(([name, value]) => encryptMcpSecret(encryptionKey, { relayId, mcp, address, name, value })),
  );
}

/** Returns what became of an invitation. */
const toInvitation = (sent: Invitation | { status: 'sent'; reason: null }): Invitation =>
  sent.status === 'sent' ? { status: 'sent' } : sent;

/** Saves the settings of one integration. The Hub checks them first. */
async function putIntegration(
  client: HubClient,
  name: Integration['name'],
  settings: Record<string, string | null>,
): Promise<void> {
  // The form has exactly the fields of the integration, and the Hub checks them again.
  switch (name) {
    case 'workos':
      await dataOf(
        api.putApiV1IntegrationsWorkos({ client, body: settings as PutApiV1IntegrationsWorkosData['body'] }),
      );
      break;
    case 'keycloak':
      await dataOf(
        api.putApiV1IntegrationsKeycloak({ client, body: settings as PutApiV1IntegrationsKeycloakData['body'] }),
      );
      break;
    case 'oidc':
      await dataOf(api.putApiV1IntegrationsOidc({ client, body: settings as PutApiV1IntegrationsOidcData['body'] }));
      break;
    case 'cloudflare':
      await dataOf(
        api.putApiV1IntegrationsCloudflare({ client, body: settings as PutApiV1IntegrationsCloudflareData['body'] }),
      );
      break;
    default:
      await dataOf(api.putApiV1IntegrationsLoki({ client, body: settings as PutApiV1IntegrationsLokiData['body'] }));
  }
}

const removeIntegration = {
  workos: api.deleteApiV1IntegrationsWorkos,
  keycloak: api.deleteApiV1IntegrationsKeycloak,
  oidc: api.deleteApiV1IntegrationsOidc,
  cloudflare: api.deleteApiV1IntegrationsCloudflare,
  loki: api.deleteApiV1IntegrationsLoki,
} satisfies Record<Integration['name'], unknown>;

/** Changes a real Hub. */
export function hubChanges(client: HubClient): Changes {
  /** Changes an app. */
  const patchClient = async (credentialId: string, body: CredentialChange): Promise<void> =>
    void (await dataOf(api.patchApiV1ClientsByCredentialId({ client, path: { credentialId }, body })));
  /** Changes an API key. */
  const patchKey = async (credentialId: string, body: CredentialChange): Promise<void> =>
    void (await dataOf(api.patchApiV1ApiKeysByCredentialId({ client, path: { credentialId }, body })));

  return {
    addRelay: async (name) => (await dataOf(api.postApiV1Relays({ client, body: { name } }))).id,
    pairingToken: async (relayId) =>
      (await dataOf(api.postApiV1RelaysByRelayIdPairingTokens({ client, path: { relayId } }))).token,
    removeRelay: async ({ id }) =>
      void (await dataOf(api.deleteApiV1RelaysByRelayId({ client, path: { relayId: id } }))),

    addMcp: async ({ relayId, name, config, secrets }): Promise<string> => {
      const encrypted = await encryptSecrets(client, { relayId, name }, config, secrets);
      const body = { relayId, name, configuration: toEntry(config), ...(encrypted && { secrets: encrypted }) };
      return (await dataOf(api.postApiV1Mcps({ client, body }))).id;
    },
    replaceConfiguration: async (mcp, config, secrets): Promise<void> => {
      const encrypted = await encryptSecrets(client, mcp, config, secrets);
      const body = {
        configuration: toEntry(config),
        expectedRevision: mcp.revision ?? '',
        ...(encrypted && { secrets: encrypted }),
      };
      await dataOf(api.putApiV1McpsByMcpIdConfiguration({ client, path: { mcpId: mcp.id }, body }));
    },
    updateMcp: async ({ id }, body) =>
      void (await dataOf(api.patchApiV1McpsByMcpId({ client, path: { mcpId: id }, body }))),
    uninstallMcp: async ({ id }): Promise<void> => {
      const path = { mcpId: id };
      const { revision } = await dataOf(api.getApiV1McpsByMcpIdConfiguration({ client, path }));
      await dataOf(api.deleteApiV1McpsByMcpIdConfiguration({ client, path, query: { expectedRevision: revision } }));
    },
    forgetMcp: async ({ id }) => void (await dataOf(api.deleteApiV1McpsByMcpId({ client, path: { mcpId: id } }))),
    reviewTools: async (toolIds): Promise<void> => {
      for (const toolId of toolIds) {
        await dataOf(api.patchApiV1ToolsByToolId({ client, path: { toolId }, body: { review: 'reviewed' } }));
      }
    },

    saveAccess: async (kind, id, next, before): Promise<void> => {
      const body = { ...next, ...(next.mcpToolGroupIds && { expectedMcpToolGroupIds: before.mcpToolGroupIds }) };
      if (kind === 'user') {
        await dataOf(api.patchApiV1UsersByUserId({ client, path: { userId: id }, body }));
      } else {
        await (kind === 'key' ? patchKey : patchClient)(id, body);
      }
    },
    setClientStatus: async ({ id }, status) => patchClient(id, { status }),
    forgetClient: async ({ id }) =>
      void (await dataOf(api.deleteApiV1ClientsByCredentialId({ client, path: { credentialId: id } }))),
    disconnectOwnClient: async (id) =>
      void (await dataOf(api.deleteApiV1MeClientsByClientId({ client, path: { clientId: id } }))),

    addUser: async (email, access) =>
      toInvitation((await dataOf(api.postApiV1Users({ client, body: { email, ...access } }))).invitation),
    inviteUser: async ({ id }) =>
      toInvitation(await dataOf(api.postApiV1UsersByUserIdInvitations({ client, path: { userId: id } }))),
    removeUser: async ({ id }) => void (await dataOf(api.deleteApiV1UsersByUserId({ client, path: { userId: id } }))),

    addGroup: async (name, access) => (await dataOf(api.postApiV1McpToolGroups({ client, body: { name, access } }))).id,
    updateGroup: async (id, input, before): Promise<void> => {
      const body = { ...input, expectedAccess: before };
      await dataOf(api.patchApiV1McpToolGroupsByMcpToolGroupId({ client, path: { mcpToolGroupId: id }, body }));
    },
    saveGroupLink: async ({ id }, { enabled, slug, prefixes }): Promise<void> => {
      const body = { link: { enabled, ...(slug !== undefined && { slug }) }, prefixes };
      await dataOf(api.patchApiV1McpToolGroupsByMcpToolGroupId({ client, path: { mcpToolGroupId: id }, body }));
    },
    removeGroup: async ({ id }) =>
      void (await dataOf(api.deleteApiV1McpToolGroupsByMcpToolGroupId({ client, path: { mcpToolGroupId: id } }))),

    addKey: async (name, expiresAt, access): Promise<{ id: string; key: string }> => {
      const body = { name, expiresAt: new Date(expiresAt).toISOString(), ...access };
      const { id, key } = await dataOf(api.postApiV1ApiKeys({ client, body }));
      return { id, key };
    },
    revokeKey: async (id) => patchKey(id, { status: 'revoked' }),
    removeKey: async (id) =>
      void (await dataOf(api.deleteApiV1ApiKeysByCredentialId({ client, path: { credentialId: id } }))),

    saveIntegration: async (name, settings) => putIntegration(client, name, settings),
    removeIntegration: async (name) => void (await dataOf(removeIntegration[name]({ client }))),
    repairAddresses: async (): Promise<void> => {
      db.addresses = (await dataOf(api.postApiV1PublicAddressesRepairs({ client }))).items;
    },
    replaceHubKey: async () => void (await dataOf(api.postApiV1HubKeyChanges({ client }))),
  };
}
