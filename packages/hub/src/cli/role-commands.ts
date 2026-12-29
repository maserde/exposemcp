import { type Action, actionDefinitions, actionSchema } from '@exposemcp/hub/http/actions.ts';
import type { Role } from '@exposemcp/hub/modules/roles/role-schemas.ts';
import { ROLES_PATH } from '@exposemcp/hub/modules/roles/roles-constants.ts';
import { cliErrors } from './cli-errors.ts';
import {
  type Command,
  type CommandInput,
  type CommandResult,
  findOne,
  required,
  table,
  terminalText,
} from './command.ts';

export const NO_ROLE_LABEL = 'no custom role';
const roleWarnings = {
  'mcps.configure':
    'Warning: mcps.configure can start programs on a Relay with management level all. Give it only to people you trust with that machine.',
  'relays.manage':
    'Warning: relays.manage can pair another machine as a Relay. That machine then receives the calls to its MCPs.',
} as const satisfies Partial<Record<Action, string>>;

/** Lists roles through the local management API. */
export function listRoles({ api }: CommandInput): Promise<Role[]> {
  return api.list<Role>(ROLES_PATH);
}

/** Finds a role by name or ID. */
export async function findRole(input: CommandInput, ref: string | undefined): Promise<Role> {
  return findOne(await listRoles(input), 'role', ref);
}

/** Formats a role ID as a terminal-safe label even if a concurrent removal hid the role. */
export function roleLabel(roles: ReadonlyMap<string, string>, roleId: string | null): string {
  return roleId === null ? NO_ROLE_LABEL : terminalText(roles.get(roleId) ?? roleId);
}

/** Validates each explicit action against the canonical catalog before calling the API. */
function parseActions(values: string[]): Action[] {
  return values.map((value) => {
    const parsed = actionSchema.safeParse(value);
    if (!parsed.success) {
      throw cliErrors.unknownRoleAction(terminalText(value), actionSchema.options.join(', '));
    }
    return parsed.data;
  });
}

/** Returns the warnings for actions actually saved on the role. */
function warningsFor(role: Role): string[] {
  return Object.entries(roleWarnings).flatMap(([action, warning]) => (role.actions.includes(action) ? [warning] : []));
}

/** Compares saved action choices, without counting implied permissions as chosen actions. */
function actionChanges(before: Role, after: Role): string {
  const added = after.actions.filter((action) => !before.actions.includes(action));
  const removed = before.actions.filter((action) => !after.actions.includes(action));
  return `Added: ${added.map(terminalText).join(', ') || 'none'}\nRemoved: ${removed.map(terminalText).join(', ') || 'none'}`;
}

export const roleCommands: Record<string, Command> = {
  'roles list': {
    help: 'Show roles, people counts, actions and IDs',
    run: async (input): Promise<CommandResult<Role[]>> => {
      const data = await listRoles(input);
      return {
        data,
        text: table(
          ['Name', 'Users', 'Actions', 'ID'],
          data.map(({ name, userCount, actions, id }) => [name, userCount, actions.join(', '), id]),
          'There are no custom roles yet.',
        ),
      };
    },
  },
  'roles actions': {
    help: 'Show each action, what it does and what it includes',
    run: async (): Promise<CommandResult<typeof actionDefinitions>> => ({
      data: actionDefinitions,
      text: table(
        ['Action', 'Description', 'Includes'],
        Object.entries(actionDefinitions).map(([action, { description, includes }]) => [
          action,
          description,
          includes.join(', ') || 'none',
        ]),
        '',
      ),
    }),
  },
  'roles create': {
    args: [['<name>', 'Name of the new role']],
    options: ['action'],
    details: 'Give at least one --action. Run hub roles actions for the available actions.',
    help: 'Create a custom role',
    run: async ({ api, args, options }): Promise<CommandResult<Role>> => {
      const name = required(args[0], 'a name for the role');
      if (!options.action?.length) {
        throw cliErrors.roleActionRequired();
      }
      const data = await api.call<Role>('POST', ROLES_PATH, { name, actions: parseActions(options.action) });
      return { data, text: `Created the role "${terminalText(data.name)}".`, warnings: warningsFor(data) };
    },
  },
  'roles change': {
    args: [['<role>', 'Role name or ID']],
    options: ['name', 'action'],
    help: 'Rename a role or replace all its actions',
    run: async (input): Promise<CommandResult<Role>> => {
      const { action, name } = input.options;
      if (name === undefined && action === undefined) {
        throw cliErrors.roleChangeRequired();
      }
      const actions = action && parseActions(action);
      const before = await findRole(input, required(input.args[0], 'the name of the role'));
      const data = await input.api.call<Role>('PATCH', `${ROLES_PATH}/${encodeURIComponent(before.id)}`, {
        name,
        actions,
        expectedActions: before.actions,
      });
      return {
        data,
        text: `Changed the role "${terminalText(data.name)}".\n${actionChanges(before, data)}`,
        warnings: warningsFor(data),
      };
    },
  },
  'roles remove': {
    args: [['<role>', 'Role name or ID']],
    help: 'Delete a custom role that no one has',
    run: async (input): Promise<CommandResult<Role>> => {
      const data = await findRole(input, required(input.args[0], 'the name of the role'));
      await input.api.call('DELETE', `${ROLES_PATH}/${encodeURIComponent(data.id)}`);
      return { data, text: `Removed the role "${terminalText(data.name)}".` };
    },
  },
};
