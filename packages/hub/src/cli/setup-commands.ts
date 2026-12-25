import { readSecret } from '@mcp-platform/shared';
import { z } from 'zod';
import { httpsUrl } from '../http/schemas.ts';
import { CALLBACK_PATH } from '../login/owner-login.ts';
import { integrationSchemas } from '../settings/integrations.ts';
import { replaceEncryptionKey, setUpHub } from '../setup/set-up-hub.ts';
import { type Command, required, table } from './command.ts';

interface Integration {
  name: string;
  configured: boolean;
  settings: Record<string, string | null> | null;
}

const setupSchema = z.object({ publicUrl: httpsUrl, ownerEmail: z.email(), workos: integrationSchemas.workos });

function parseInput<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('\n'));
  }
  return parsed.data;
}

function checklist(publicUrl: string, ownerEmail: string): string {
  const domain = new URL(publicUrl).hostname.split('.').slice(1).join('.');
  return `Saved. The Hub uses the new settings at once. Now do this in the WorkOS dashboard:

  1. Redirects: add ${publicUrl}${CALLBACK_PATH}
  2. Authentication: turn on Google
  3. Connect, Configuration: turn on "Client ID Metadata Document" and "Dynamic Client Registration"
  4. Connect, Configuration, Resource Indicators: add https://mcp-*.${domain}/mcp

Then log in at ${publicUrl}/auth/login as ${ownerEmail}. The first login connects this account to the Hub.`;
}

export const setupCommands: Record<string, Command> = {
  setup: {
    usage: '--url <hub address> --email <owner> --client-id <id> --authkit-url <address>',
    help: 'First setup, or repair a login that does not work. It asks for the API key of WorkOS',
    run: async ({ options, paths }) => {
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
    usage: '',
    help: 'Create a new encryption key after the old one was lost. It removes all saved secrets, so run "hub setup" again',
    run: async ({ paths }) => {
      await replaceEncryptionKey(paths);
      return { data: { status: 'created' }, text: 'Created a new key. Now run "hub setup" again.' };
    },
  },
  'integrations list': {
    usage: '',
    help: 'Show the integration settings, without secrets',
    run: async ({ api }) => {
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
    usage: 'workos --client-id <id> --authkit-url <address> | loki --url <address> [--username <name>] [--tenant <id>]',
    help: 'Test and save an integration. It asks for its secret',
    run: async ({ args: [name], options, api }) => {
      if (name !== 'workos' && name !== 'loki') {
        throw new Error('Add "workos" or "loki".');
      }
      const body =
        name === 'workos'
          ? {
              clientId: options['client-id'],
              authkitUrl: options['authkit-url'],
              apiKey: await readSecret('WorkOS API key (hidden): '),
            }
          : {
              url: options.url,
              username: options.username ?? null,
              tenantId: options.tenant ?? null,
              password: options.username ? await readSecret('Loki password (hidden): ') : null,
            };
      const data = await api.call('PUT', `/api/v1/integrations/${name}`, body);
      return { data, text: `Tested and saved "${name}".` };
    },
  },
  'integrations remove': {
    usage: 'workos|loki',
    help: 'Delete the settings of an integration',
    run: async ({ args: [name], api }) => {
      await api.call('DELETE', `/api/v1/integrations/${required(name, 'the name of the integration')}`);
      return { data: { name }, text: `Removed "${name}".` };
    },
  },
};
