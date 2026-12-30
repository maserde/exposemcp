import { createInterface } from 'node:readline';
import { httpsUrl } from '@exposemcp/hub/http/schemas.ts';
import { providerCandidate } from '@exposemcp/hub/integrations/active-login-provider.ts';
import { PUBLIC_ADDRESSES_PATH } from '@exposemcp/hub/modules/external-resources/external-resources-constants.ts';
import type { PublicAddressResponse } from '@exposemcp/hub/modules/external-resources/public-address-schemas.ts';
import type { IntegrationResponse } from '@exposemcp/hub/modules/integration-settings/integration-schemas.ts';
import {
  type IntegrationName,
  type IntegrationSettings,
  integrationSchemas,
  type ProviderIdentity,
  type ProviderName,
  providerNames,
} from '@exposemcp/hub/settings/integrations.ts';
import { changeLoginProvider } from '@exposemcp/hub/setup/change-login-provider.ts';
import { replaceEncryptionKey, setUpHub } from '@exposemcp/hub/setup/set-up-hub.ts';
import { readSecret, terminalText } from '@exposemcp/shared';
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

interface RemovedIntegration {
  name: string | undefined;
}

interface HubSetupResult {
  publicUrl: string;
  ownerEmail: string;
}

type Integration = IntegrationResponse;

type PublicAddress = PublicAddressResponse;

const setupSchema = z.object({ publicUrl: httpsUrl, ownerEmail: z.email() });

const providerOptions = ['client-id', 'authkit-url', 'provider', 'issuer-url', 'invitation-url'] as const;

const providerPrerequisites = `Before running this command with Keycloak or OIDC:
  Create a confidential client for the Hub. Have its client ID, secret and exact issuer URL ready.
  Register https://<hub-hostname>/auth/callback as a redirect URI. Use your public Hub hostname.
  Enable authorization code flow, PKCE S256 and refresh tokens. Allow openid, profile and email.
  Allow offline_access if advertised. The owner needs a verified, current email.
  Keycloak: use the realm issuer, enable Client authentication and Standard flow, and allow
  https://<hub-hostname> as a post-logout redirect URI. The Hub tests Standard flow and the callback.
  OIDC: return a signed ID token with a stable sub and support fresh login with auth_time.`;

type SecretReader = (prompt: string) => Promise<string>;

type ProviderInput =
  | { workos: IntegrationSettings<'workos'> }
  | { provider: 'oidc' | 'keycloak'; settings: IntegrationSettings<'oidc' | 'keycloak'> };

/** Validates provider-specific options before asking for credentials. */
function setupProvider(options: CommandInput['options']): z.infer<typeof providerNames> {
  const name = parseInput(providerNames, options.provider ?? 'workos');

  const incompatible: string[] = [];
  if (name === 'workos' && options['issuer-url'] !== undefined) {
    incompatible.push('--issuer-url');
  }

  if (name !== 'workos' && options['authkit-url'] !== undefined) {
    incompatible.push('--authkit-url');
  }

  if (name !== 'oidc' && options['invitation-url'] !== undefined) {
    incompatible.push('--invitation-url');
  }

  if (incompatible.length) {
    throw cliErrors.invalidSetupInput(`${incompatible.join(', ')} cannot be used with ${name}.`);
  }

  return name;
}

/** Requests the secret only on the hidden input channel. */
async function readOidc(
  name: 'oidc' | 'keycloak',
  options: CommandInput['options'],
  secretReader: SecretReader = readSecret,
): Promise<IntegrationSettings<'oidc' | 'keycloak'>> {
  return parseInput(integrationSchemas[name], {
    clientId: required(options['client-id'], '--client-id'),
    issuerUrl: required(options['issuer-url'], '--issuer-url'),
    ...(name === 'oidc' ? { invitationUrl: options['invitation-url'] ?? null } : {}),
    clientSecret: await secretReader('Client secret (hidden): '),
  });
}

/** Uses the same required options and hidden prompts for setup and replacement. */
async function readProvider(
  name: ProviderName,
  options: CommandInput['options'],
  secretReader: SecretReader,
): Promise<ProviderInput> {
  if (name !== 'workos') {
    return { provider: name, settings: await readOidc(name, options, secretReader) };
  }

  const workos = parseInput(integrationSchemas.workos, {
    clientId: required(options['client-id'], '--client-id from WorkOS'),
    authkitUrl: required(options['authkit-url'], '--authkit-url from WorkOS'),
    apiKey: await secretReader('WorkOS API key (hidden): '),
  });

  return { workos };
}

/** Keeps warnings off JSON stdout and names the exact change before requesting confirmation. */
function warnAboutChange(hostname: string, previous: ProviderIdentity, next: ProviderIdentity): void {
  process.stderr.write(
    `Change ${previous.name} (${terminalText(previous.identity)}) to ${next.name} (${terminalText(next.identity)}).\n`,
  );
  process.stderr.write(`Everyone must log in again. MCP apps must connect again.
Client apps are deleted with their saved access and limits, also remembered apps. API keys keep working.
The owner and listed people are linked once by verified email.
If the provider confirms emails without checking them, someone else can become the owner.
For a different email, update the users list. For the owner, use hub setup --email.
Only a backup can undo this. Back up first with hub backup export.
`);

  if (previous.name === 'workos') {
    process.stderr.write('The owner can delete the old WorkOS application by hand.\n');
  }

  process.stderr.write(`Type ${hostname} to confirm: `);
}

/** Holds one pipe reader across validation so a buffered second line is not lost or trimmed. */
async function runProviderChange({ paths, options }: CommandInput): Promise<CommandResult<CommandStatus>> {
  required(options.provider, '--provider');
  const name = setupProvider(options);
  const pipe = process.stdin.isTTY ? undefined : createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = pipe?.[Symbol.asyncIterator]();

  try {
    const publicUrl = await changeLoginProvider(paths, {
      readCandidate: async () => {
        const reader = lines ? async () => (await lines.next()).value?.trim() ?? '' : readSecret;
        const input = await readProvider(name, options, reader);

        return providerCandidate(name, 'workos' in input ? input.workos : input.settings);
      },
      confirm: async (hostname, previous, next) => {
        warnAboutChange(hostname, previous, next);
        if (lines) {
          return (await lines.next()).value ?? '';
        }

        const terminal = createInterface({ input: process.stdin, output: process.stderr });
        try {
          return (await terminal[Symbol.asyncIterator]().next()).value ?? '';
        } finally {
          terminal.close();
        }
      },
    });

    return { data: { status: 'changed' }, text: changeChecklist(name, publicUrl) };
  } finally {
    pipe?.close();
  }
}

/** WorkOS credentials are tested without checking sign-in methods or application redirects. */
function workOsSteps(publicUrl: string): string {
  return `In WorkOS, enable a sign-in method for your users, such as Google.
  In Applications > Redirects, set the Initiate login URI to ${publicUrl}/auth/login for invitations
  and the default redirect URI to ${publicUrl}/auth/callback.`;
}

/** Lists only the steps still needed for an existing Hub. */
export function changeChecklist(name: ProviderName, publicUrl: string): string {
  const steps = ['Start the Hub.'];
  if (name === 'workos') {
    steps.push(workOsSteps(publicUrl));
  }

  steps.push(`Log in at ${publicUrl}/auth/login with the verified owner email.`);
  steps.push('Ask everyone to sign in again and register their MCP apps again.');

  return `Saved.\n\n${steps.map((step, index) => `  ${index + 1}. ${step}`).join('\n')}`;
}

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
export function setupChecklist(name: ProviderName, { publicUrl, ownerEmail }: HubSetupResult): string {
  const steps = ['Saved.'];
  if (name === 'workos') {
    steps.push(workOsSteps(publicUrl));
  }

  const domain = new URL(publicUrl).hostname.split('.').slice(1).join('.');
  steps.push(`If the Hub is not reachable yet, connect Cloudflare:
  Create an API token at https://dash.cloudflare.com/profile/api-tokens with these permissions, only for ${domain}:
     Account, Cloudflare One Connector: cloudflared, Edit (or the older name: Cloudflare Tunnel)
     Zone, DNS, Edit
     Zone, Zone, Read
  Run "hub integrations set cloudflare" and enter the token.
  The Hub then creates its tunnel and DNS records itself.`);

  steps.push(`Log in at ${publicUrl}/auth/login as ${ownerEmail} and check ${publicUrl}/api/v1/session.`);

  return steps.join('\n\n');
}

/** Collects settings and prompts for the credentials required by the selected integration. */
async function readIntegration(
  name: IntegrationName,
  options: CommandInput['options'],
): Promise<WorkOsCliInput | CloudflareCliInput | LokiCliInput | IntegrationSettings<'oidc' | 'keycloak'>> {
  switch (name) {
    case 'keycloak':
    case 'oidc':
      return readOidc(name, options);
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
    ['Type', 'Name', 'Status', 'Error'],
    addresses.map(({ type, name, status, error }) => [type, name, status, error ?? '']),
    'The Hub manages no public address yet.',
  );

/** Tests and saves the integration selected by the command path. */
async function saveIntegration(
  name: IntegrationName,
  { options, api }: CommandInput,
): Promise<CommandResult<Integration>> {
  const data = await api.call<IntegrationResponse>(
    'PUT',
    `/api/v1/integrations/${name}`,
    await readIntegration(name, options),
  );

  return { data, text: `Tested and saved "${name}".` };
}

export const setupCommands: Record<string, Command> = {
  setup: {
    options: ['url', 'email', ...providerOptions],
    summary: 'Set up the Hub or repair login',
    help: 'Set up or repair login. To switch providers or issuers, use hub login-provider change',
    details: providerPrerequisites,
    run: async ({ options, paths }: CommandInput): Promise<CommandResult<HubSetupResult>> => {
      const provider = setupProvider(options);
      const data = parseInput(setupSchema, {
        publicUrl: required(options.url, '--url with the address of the Hub'),
        ownerEmail: required(options.email, '--email with the account of the owner'),
      });

      const input = await readProvider(provider, options, readSecret);
      await setUpHub(paths, { ...data, ...input });

      return { data, text: setupChecklist(provider, data) };
    },
  },
  'login-provider change': {
    options: providerOptions,
    summary: 'Change the login provider or issuer',
    details: providerPrerequisites,
    help: 'Stop the Hub first. Supply --provider and client settings. Enter the secret, then the Hub hostname on the next line. This ends sessions and deletes client apps with their saved access.',
    run: runProviderChange,
  },
  'encryption create': {
    help: 'Create a new encryption key after the old one was lost. It removes all saved secrets, so run "hub setup" again',
    run: async ({ paths }: CommandInput): Promise<CommandResult<CommandStatus>> => {
      await replaceEncryptionKey(paths);
      return { data: { status: 'created' }, text: 'Created a new key. Now run "hub setup" again.' };
    },
  },
  'integrations list': {
    help: 'Show the integration settings, without secrets',
    run: async ({ api }: CommandInput): Promise<CommandResult<Integration[]>> => {
      const data = await api.list<Integration>('/api/v1/integrations');
      const rows = data.map(
        ({ name, configured, settings }) =>
          [
            name,
            configured ? 'set up' : 'not set up',
            Object.entries(settings ?? {})
              .map(([field, value]) => `${field}=${value}`)
              .join(' '),
          ] as const,
      );
      return { data, text: table(['Name', 'Status', 'Settings'], rows, '') };
    },
  },
  'integrations set keycloak': {
    options: ['client-id', 'issuer-url'],
    help: 'Test and save Keycloak settings using a hidden client secret',
    run: (input: CommandInput): Promise<CommandResult<Integration>> => saveIntegration('keycloak', input),
  },
  'integrations set oidc': {
    options: ['client-id', 'issuer-url', 'invitation-url'],
    help: 'Test and save OIDC settings using a hidden client secret',
    run: (input: CommandInput): Promise<CommandResult<Integration>> => saveIntegration('oidc', input),
  },
  'integrations set workos': {
    options: ['client-id', 'authkit-url'],
    help: 'Test and save WorkOS settings. It asks for the API key',
    run: (input: CommandInput): Promise<CommandResult<Integration>> => saveIntegration('workos', input),
  },
  'integrations set cloudflare': {
    help: 'Test and save Cloudflare settings. It asks for the API token',
    run: (input: CommandInput): Promise<CommandResult<Integration>> => saveIntegration('cloudflare', input),
  },
  'integrations set loki': {
    options: ['url', 'username', 'tenant'],
    help: 'Test and save Loki settings. With a username, it asks for the password',
    run: (input: CommandInput): Promise<CommandResult<Integration>> => saveIntegration('loki', input),
  },
  'addresses list': {
    help: 'Compare the tunnel, DNS records and WorkOS callback with what the Hub needs',
    run: async ({ api }: CommandInput): Promise<CommandResult<PublicAddress[]>> => {
      const data = await api.list<PublicAddress>(PUBLIC_ADDRESSES_PATH);
      return { data, text: addressTable(data) };
    },
  },
  'addresses repair': {
    help: 'Finish failed steps, and restore what was changed or deleted outside of the Hub',
    run: async ({ api }: CommandInput): Promise<CommandResult<PublicAddress[]>> => {
      const { items } = await api.call<PublicAddressRepairResponse>('POST', `${PUBLIC_ADDRESSES_PATH}/repairs`);

      return { data: items, text: addressTable(items) };
    },
  },
  'integrations remove': {
    args: [['<integration>', 'Integration name: workos, keycloak, oidc, cloudflare, or loki']],
    help: 'Delete the settings of an integration. The tunnel, DNS records and WorkOS callback stay',
    run: async ({ args: [name], api }: CommandInput): Promise<CommandResult<RemovedIntegration>> => {
      await api.call('DELETE', `/api/v1/integrations/${required(name, 'the name of the integration')}`);

      return { data: { name }, text: `Removed "${name}".` };
    },
  },
};
