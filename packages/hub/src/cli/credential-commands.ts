import { type Command, type CommandInput, findOne, required, table } from './command.ts';
import { listMcps, type Tool } from './mcp-commands.ts';

interface Credential {
  id: string;
  name: string;
  status: string;
  userEmail: string | null;
  redirectUris: string[];
  keyHint: string | null;
  expiresAt: string | null;
  requestedMcpId: string | null;
  access: { mcpId: string }[];
  createdAt: string;
}

interface ApprovalWindow {
  expiresAt: string;
  grantIds: string[];
}

const GRANTS = '/api/v1/oauth-grants';
const WINDOW = '/api/v1/approval-window';
const DAY_MS = 24 * 60 * 60_000;
const ACCESS_USAGE = '--mcp <mcp>... [--tool <name>]... [--future-tools]';

/** Reads `--mcp`, `--tool` and `--future-tools`. Without `--tool`, all current tools are allowed (BE-21). */
async function readAccess(input: CommandInput, defaultMcpId: string | null = null) {
  const { mcp = defaultMcpId ? [defaultMcpId] : [], tool, 'future-tools': includeFutureTools = false } = input.options;
  if (mcp.length === 0) {
    throw new Error('Add at least one MCP with --mcp <mcp>.');
  }
  if (tool && mcp.length > 1) {
    throw new Error('--tool works only with one --mcp.');
  }
  const known = await listMcps(input);
  return Promise.all(
    mcp.map(async (ref) => {
      const { id: mcpId } = findOne(known, 'MCP', ref);
      if (!tool) {
        return { mcpId, includeFutureTools };
      }
      const tools = await input.api.list<Tool>(`/api/v1/mcps/${mcpId}/tools`);
      return { mcpId, includeFutureTools, toolIds: tool.map((name) => findOne(tools, 'tool', name).id) };
    }),
  );
}

/** An app can choose any name, so the MCP, user and addresses must be visible too (BE-09). */
async function clientTable(input: CommandInput, clients: Credential[], empty: string): Promise<string> {
  const names = new Map((await listMcps(input)).map(({ id, name }) => [id, name]));
  const rows = clients.map(({ id, name, status, userEmail, redirectUris, requestedMcpId, access, createdAt }) => {
    const mcpIds = status === 'pending' ? [requestedMcpId ?? ''] : access.map(({ mcpId }) => mcpId);
    const mcps = mcpIds.map((mcpId) => names.get(mcpId) ?? 'removed MCP').join(',') || 'no MCP';
    return [name, status, mcps, userEmail, createdAt, redirectUris.join(' ') || 'unknown address', id];
  });
  return table(rows, empty);
}

/** Ends the approval window early, and shows who used it (BE-47). */
async function stopApprovals(input: CommandInput) {
  const data = await input.api.call<ApprovalWindow>('GET', WINDOW);
  await input.api.call('DELETE', WINDOW);
  const admitted = (await input.api.list<Credential>(GRANTS)).filter(({ id }) => data.grantIds.includes(id));
  const rows = await clientTable(input, admitted, 'No new app got access.');
  return { data, text: `Closed. Block an app that you do not know with "hub clients revoke <id>".\n${rows}` };
}

/** Both kinds of credentials have the same commands to change and remove them. */
function commonCommands(subject: string, path: string, kind: string): Record<string, Command> {
  const find = async (input: CommandInput) => findOne(await input.api.list<Credential>(path), kind, input.args[0]);
  const update = async (input: CommandInput, { id }: Credential, change: object, text: string) => ({
    data: await input.api.call<Credential>('PATCH', `${path}/${id}`, change),
    text,
  });
  return {
    [`${subject} access`]: {
      usage: `<name> ${ACCESS_USAGE}`,
      help: `Replace what this ${kind} can use`,
      run: async (input) => {
        const credential = await find(input);
        const access = await readAccess(input);
        return update(input, credential, { access }, `Changed the access of "${credential.name}".`);
      },
    },
    [`${subject} revoke`]: {
      usage: '<name>',
      help: `Block this ${kind} at once`,
      run: async (input) => {
        const credential = await find(input);
        return update(input, credential, { status: 'revoked' }, `"${credential.name}" is blocked now.`);
      },
    },
    [`${subject} remove`]: {
      usage: '<name>',
      help: `Delete this ${kind}`,
      run: async (input) => {
        const data = await find(input);
        await input.api.call('DELETE', `${path}/${data.id}`);
        return { data, text: `Removed "${data.name}".` };
      },
    },
  };
}

export const credentialCommands: Record<string, Command> = {
  'keys list': {
    usage: '',
    help: 'Show the API keys',
    run: async ({ api }) => {
      const data = await api.list<Credential>('/api/v1/api-keys');
      const rows = data.map((key) => [key.name, key.status, `••••${key.keyHint}`, `until ${key.expiresAt}`, key.id]);
      return { data, text: table(rows, 'There are no API keys yet.') };
    },
  },
  'keys create': {
    usage: `<name> --days <number> ${ACCESS_USAGE}`,
    help: 'Create an API key for a script. It is shown only once',
    run: async (input) => {
      const name = required(input.args[0], 'a name for the API key');
      const days = Number(required(input.options.days, 'how long the key works, for example --days 90'));
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        throw new Error('--days must be a number from 1 to 3650.');
      }
      const expiresAt = new Date(Date.now() + days * DAY_MS).toISOString();
      const body = { name, expiresAt, access: await readAccess(input) };
      const data = await input.api.call<Credential & { key: string }>('POST', '/api/v1/api-keys', body);
      return { data, text: `API key "${name}", valid until ${expiresAt}. It is shown only now:\n${data.key}` };
    },
  },
  ...commonCommands('keys', '/api/v1/api-keys', 'API key'),
  'clients list': {
    usage: '',
    help: 'Show the client apps that asked for access, with the MCP, user, time and redirect addresses',
    run: async (input) => {
      const data = await input.api.list<Credential>(GRANTS);
      return { data, text: await clientTable(input, data, 'No client app has asked for access yet.') };
    },
  },
  'clients approve-all': {
    usage: '[--mcp <mcp>]... | --stop',
    help: 'For 10 minutes, apps that you log in to get access at once. Without --mcp, this works for every exposed MCP. Use --stop to end it earlier and show the apps that got access',
    run: async (input) => {
      if (input.options.stop) {
        if (input.options.mcp) {
          throw new Error('Use --stop without --mcp.');
        }
        return stopApprovals(input);
      }
      const known = await listMcps(input);
      const mcpIds = input.options.mcp?.map((ref) => findOne(known, 'MCP', ref).id) ?? null;
      const data = await input.api.call<ApprovalWindow>('PUT', WINDOW, { mcpIds });
      const text = `Open until ${data.expiresAt}, only for the account of the owner.
Add your MCPs in the client apps now. Apps that already wait must connect again.
Then run "hub clients approve-all --stop" to close it and check the new apps.`;
      return { data, text };
    },
  },
  'clients approve': {
    usage: `<id> [${ACCESS_USAGE.replace(' [', '] [')} [--remember-app]`,
    help: 'Approve a client app. Check its user and address first, because it chose its name itself. Without --mcp, it gets the MCP it asked for. Use --remember-app for apps that register again each time, such as Gemini',
    run: async (input) => {
      const grants = await input.api.list<Credential>(GRANTS);
      const grant = findOne(grants, 'client', input.args[0]);
      const access = await readAccess(input, grant.requestedMcpId);
      const data = await input.api.call<Credential>('PATCH', `${GRANTS}/${grant.id}`, {
        status: 'active',
        rememberApp: input.options['remember-app'] ?? false,
        access,
      });
      return { data, text: `Approved "${grant.name}" for ${grant.userEmail}.` };
    },
  },
  ...commonCommands('clients', GRANTS, 'client'),
};
