import { type Command, findOne, required, table } from './command.ts';
import { listMcps } from './mcp-commands.ts';

interface User {
  id: string;
  email: string;
  mcpIds: string[];
  createdAt: string;
}

const USERS = '/api/v1/users';

export const userCommands: Record<string, Command> = {
  'users list': {
    usage: '',
    help: 'Show the people whose clients get access without waiting, and to which MCPs',
    run: async (input) => {
      const data = await input.api.list<User>(USERS);
      const names = new Map((await listMcps(input)).map(({ id, name }) => [id, name]));
      const rows = data.map(({ id, email, mcpIds, createdAt }) => [
        email,
        mcpIds.map((mcpId) => names.get(mcpId) ?? 'removed MCP').join(',') || 'no MCP',
        createdAt,
        id,
      ]);
      return { data, text: table(rows, 'There are no users on the list yet.') };
    },
  },
  'users allow': {
    usage: '<email> --mcp <mcp>...',
    help: 'Give the clients of this person access at once, only to these MCPs. For a person on the list, this replaces the MCPs, and their clients lose the others',
    run: async (input) => {
      const email = required(input.args[0], 'the email of the person').toLowerCase();
      const refs = input.options.mcp ?? [];
      if (refs.length === 0) {
        throw new Error('Add at least one MCP with --mcp <mcp>.');
      }
      const known = await listMcps(input);
      const mcps = refs.map((ref) => findOne(known, 'MCP', ref));
      const mcpIds = mcps.map(({ id }) => id);
      const current = (await input.api.list<User>(USERS)).find((user) => user.email === email);
      const data = current
        ? await input.api.call<User>('PATCH', `${USERS}/${current.id}`, { mcpIds })
        : await input.api.call<User>('POST', USERS, { email, mcpIds });
      return {
        data,
        text: `New clients of ${email} get access at once to: ${mcps.map(({ name }) => name).join(', ')}.
Clients that already wait must connect again. Blocked clients stay blocked.`,
      };
    },
  },
  'users remove': {
    usage: '<email>',
    help: 'Remove this person and block all their clients at once, also clients that you approved yourself',
    run: async ({ args: [email], api }) => {
      const users = (await api.list<User>(USERS)).map((user) => ({ ...user, name: user.email }));
      const { name: _name, ...data } = findOne(users, 'user', email?.toLowerCase());
      await api.call('DELETE', `${USERS}/${data.id}`);
      return { data, text: `Removed ${data.email}. All their clients are blocked now.` };
    },
  },
};
