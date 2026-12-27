import { httpsUrl } from '@exposemcp/hub/http/schemas.ts';
import { PUBLIC_ADDRESSES_PATH } from '@exposemcp/hub/modules/external-resources/external-resources-constants.ts';
import type { PublicAddressResponse } from '@exposemcp/hub/modules/external-resources/public-address-schemas.ts';
import type { IntegrationResponse } from '@exposemcp/hub/modules/integration-settings/integration-schemas.ts';
import { integrationSchemas } from '@exposemcp/hub/settings/integrations.ts';
import { replaceEncryptionKey, setUpHub } from '@exposemcp/hub/setup/set-up-hub.ts';
import { readSecret } from '@exposemcp/shared';
import { z } from 'zod';
import { cliErrors } from './cli-errors.ts';
import type { CommandResult, CommandStatus } from './command.ts';
import { type Command, type CommandInput, required, table } from './command.ts';

interface PublicAddressRepairResponse {
  items: PublicAddressResponse[];
}

interface WorkOsCliInput {
  clientId: string | undefined;
  authkitUrl: string | undefined;
  apiKey: string;
}

interface CloudflareCliInput {
  apiToken: string;
}

interface LokiCliInput {
  url: string | undefined;
  username: string | null;
  tenantId: string | null;
  password: string | null;
}

type WorkOsCliOption = 'authkit-url' | 'client-id';

type LokiCliOption = 'tenant' | 'url' | 'username';

interface RemovedIntegration {
  name: string | undefined;
}

interface HubSetupResult {
  publicUrl: string;
  ownerEmail: string;
}

type Integration = IntegrationResponse;

type PublicAddress = PublicAddressResponse;

const setupSchema = z.object({ publicUrl: httpsUrl, ownerEmail: z.email(), workos: integrationSchemas.workos });

/** Validates CLI setup values and reports all schema issues with their field paths. */
function parseInput<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw cliErrors.invalidSetupInput(
      parsed.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('\n'),
    );
  }
  return parsed.data;
}

/** Formats the remaining integration and owner login steps after saving Hub settings. */
function checklist(publicUrl: string, ownerEmail: string): string {
  const domain = new URL(publicUrl).hostname.split('.').slice(1).join('.');
  return `Saved. The Hub uses the new settings at once. Now do this in the WorkOS dashboard:

  1. Authentication: turn on Google
  2. Connect, Configuration: turn on "Client ID Metadata Document" and "Dynamic Client Registration"
  3. Applications, your application, Redirects: set "Initiate login URI" to ${publicUrl}/auth/login
     and the default redirect URI to ${publicUrl}/auth/callback. Without the first one, invitation links do not work

Then connect Cloudflare. The Hub creates its tunnel, DNS records and WorkOS addresses itself:

  4. Create an API token at https://dash.cloudflare.com/profile/api-tokens with these permissions, only for ${domain}:
     Account, Cloudflare One Connector: cloudflared, Edit (or the older name: Cloudflare Tunnel)
     Zone, DNS, Edit
     Zone, Zone, Read
  5. Run "hub integrations set cloudflare" and enter the token

Then log in at ${publicUrl}/auth/login as ${ownerEmail}. The first login connects this account to the Hub.`;
}

/** Collects settings and prompts for the credentials required by the selected integration. */
async function readIntegration(
  name: 'workos' | 'cloudflare' | 'loki',
  options: CommandInput['options'],
): Promise<WorkOsCliInput | CloudflareCliInput | LokiCliInput> {
  switch (name) {
    case 'workos':
      return {
        clientId: options['client-id'],
        authkitUrl: options['authkit-url'],
        apiKey: await readSecret('WorkOS API key (hidden): '),
      };
    case 'cloudflare':
      return { apiToken: await readSecret('Cloudflare API token (hidden): ') };
    case 'loki':
      return {
        url: options.url,
        username: options.username ?? null,
        tenantId: options.tenant ?? null,
        password: options.username ? await readSecret('Loki password (hidden): ') : null,
      };
  }
}

/** Formats public address status and any errors for terminal output. */
const addressTable = (addresses: PublicAddress[]): string =>
  table(
    addresses.map(({ type, name, status, error }) => [type, name, status, error ?? '']),
    'The Hub manages no public address yet.',
  );

export const setupCommands: Record<string, Command> = {
  setup: {
    input: { maxArgs: 0, options: ['url', 'email', 'client-id', 'authkit-url'] },
    usage: '--url <hub address> --email <owner> --client-id <id> --authkit-url <address>',
    help: 'First setup, or repair a login that does not work. It asks for the API key of WorkOS',
    run: async ({ options, paths }: CommandInput): Promise<CommandResult<HubSetupResult>> => {
      const input = parseInput(setupSchema, {
        publicUrl: required(options.url, '--url with the address of the Hub'),
        ownerEmail: required(options.email, '--email with the Google account of the owner'),
        workos: {
          clientId: required(options['client-id'], '--client-id from WorkOS'),
          authkitUrl: required(options['authkit-url'], '--authkit-url from WorkOS'),
          apiKey: await readSecret('WorkOS API key (hidden): '),
        },
      });
      await setUpHub(paths, input);
      const { publicUrl, ownerEmail } = input;
      return { data: { publicUrl, ownerEmail }, text: checklist(publicUrl, ownerEmail) };
    },
  },
  'encryption create': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Create a new encryption key after the old one was lost. It removes all saved secrets, so run "hub setup" again',
    run: async ({ paths }: CommandInput): Promise<CommandResult<CommandStatus>> => {
      await replaceEncryptionKey(paths);
      return { data: { status: 'created' }, text: 'Created a new key. Now run "hub setup" again.' };
    },
  },
  'integrations list': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Show the integration settings, without secrets',
    run: async ({ api }: CommandInput): Promise<CommandResult<Integration[]>> => {
      const data = await api.list<Integration>('/api/v1/integrations');
      const rows = data.map(({ name, configured, settings }) => [
        name,
        configured ? 'set up' : 'not set up',
        Object.entries(settings ?? {})
          .map(([field, value]) => `${field}=${value}`)
          .join(' '),
      ]);
      return { data, text: table(rows, '') };
    },
  },
  'integrations set': {
    input: {
      maxArgs: 1,
      /** Returns the flags accepted for the selected integration. */
      options: ([name]: string[]): WorkOsCliOption[] | LokiCliOption[] =>
        name === 'workos' ? ['client-id', 'authkit-url'] : name === 'loki' ? ['url', 'username', 'tenant'] : [],
    },
    usage:
      'workos --client-id <id> --authkit-url <address> | cloudflare | loki --url <address> [--username <name>] [--tenant <id>]',
    help: 'Test and save an integration. It asks for its secret',
    run: async ({ args: [name], options, api }: CommandInput): Promise<CommandResult<Integration>> => {
      if (name !== 'workos' && name !== 'cloudflare' && name !== 'loki') {
        throw cliErrors.unknownIntegration();
      }
      const data = await api.call<IntegrationResponse>(
        'PUT',
        `/api/v1/integrations/${name}`,
        await readIntegration(name, options),
      );
      return { data, text: `Tested and saved "${name}".` };
    },
  },
  'addresses list': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Compare the tunnel, DNS records and WorkOS addresses with what the Hub needs',
    run: async ({ api }: CommandInput): Promise<CommandResult<PublicAddress[]>> => {
      const data = await api.list<PublicAddress>(PUBLIC_ADDRESSES_PATH);
      return { data, text: addressTable(data) };
    },
  },
  'addresses repair': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Finish failed steps, and restore what was changed or deleted outside of the Hub',
    run: async ({ api }: CommandInput): Promise<CommandResult<PublicAddress[]>> => {
      const { items } = await api.call<PublicAddressRepairResponse>('POST', `${PUBLIC_ADDRESSES_PATH}/repairs`);
      return { data: items, text: addressTable(items) };
    },
  },
  'integrations remove': {
    input: { maxArgs: 1, options: [] },
    usage: 'workos|cloudflare|loki',
    help: 'Delete the settings of an integration. The tunnel, DNS records and WorkOS addresses stay',
    run: async ({ args: [name], api }: CommandInput): Promise<CommandResult<RemovedIntegration>> => {
      await api.call('DELETE', `/api/v1/integrations/${required(name, 'the name of the integration')}`);
      return { data: { name }, text: `Removed "${name}".` };
    },
  },
};
