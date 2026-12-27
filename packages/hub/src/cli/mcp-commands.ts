import type { McpResponse, ToolResponse } from '@exposemcp/hub/modules/mcps/mcp-schemas.ts';
import { MCPS_PATH, TOOLS_PATH } from '@exposemcp/hub/modules/mcps/mcps-constants.ts';
import { cliErrors } from './cli-errors.ts';
import { type Command, type CommandInput, type CommandResult, findOne, table } from './command.ts';

export type Mcp = McpResponse;
export type Tool = ToolResponse;

/** Fetches all reported MCP records through the paginated owner API. */
export const listMcps = ({ api }: CommandInput): Promise<Mcp[]> => api.list<Mcp>(MCPS_PATH);
/** Resolves the first CLI argument as an MCP name or ID. */
const findMcp = async (input: CommandInput): Promise<Mcp> => findOne(await listMcps(input), 'MCP', input.args[0]);

/** Updates the selected MCP and formats the result from the returned record. */
async function updateMcp(
  input: CommandInput,
  change: object,
  describe: (mcp: Mcp) => string,
): Promise<CommandResult<Mcp>> {
  const { id } = await findMcp(input);
  const data = await input.api.call<Mcp>('PATCH', `${MCPS_PATH}/${id}`, change);
  return { data, text: describe(data) };
}

export const mcpCommands: Record<string, Command> = {
  'mcps list': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Show the MCPs of all Relays',
    run: async (input: CommandInput): Promise<CommandResult<Mcp[]>> => {
      const data = await listMcps(input);
      const rows = data.map(({ id, name, status, exposed, url }) => [name, status, exposed ? url : 'hidden', id]);
      return { data, text: table(rows, 'No Relay has reported an MCP yet.') };
    },
  },
  'mcps expose': {
    input: { maxArgs: 1, options: ['hostname'] },
    usage: '<mcp> [--hostname <name>]',
    help: 'Make an MCP reachable for approved clients',
    run: (input: CommandInput): Promise<CommandResult<Mcp>> => {
      const { hostname } = input.options;
      return updateMcp(
        input,
        { exposed: true, ...(hostname && { hostname }) },
        ({ name, url }) => `Exposed "${name}" at ${url}`,
      );
    },
  },
  'mcps hide': {
    input: { maxArgs: 1, options: [] },
    usage: '<mcp>',
    help: 'Make an MCP unreachable. Its address and the access of clients stay saved, but clients may have to log in again',
    run: (input: CommandInput): Promise<CommandResult<Mcp>> =>
      updateMcp(input, { exposed: false }, ({ name }) => `"${name}" is no longer reachable.`),
  },
  'mcps log-inputs': {
    input: { maxArgs: 2, options: [] },
    usage: '<mcp> on|off',
    help: 'Write the inputs of tool calls to the audit log, or stop it',
    run: (input: CommandInput): Promise<CommandResult<Mcp>> => {
      const state = input.args[1];
      if (state !== 'on' && state !== 'off') {
        throw cliErrors.mcpExposureActionRequired();
      }
      return updateMcp(input, { logInputs: state === 'on' }, ({ name }) =>
        state === 'off'
          ? `The inputs of "${name}" are no longer logged.`
          : `The inputs of "${name}" are logged now.\nWarning: with Loki, everyone who can read its logs can read the inputs, for example SQL queries and commands. Hiding of secrets is not perfect.`,
      );
    },
  },
  'mcps remove': {
    input: { maxArgs: 1, options: [] },
    usage: '<mcp>',
    help: 'Forget an MCP that its Relay no longer offers, with all access to it',
    run: async (input: CommandInput): Promise<CommandResult<Mcp>> => {
      const data = await findMcp(input);
      await input.api.call('DELETE', `${MCPS_PATH}/${data.id}`);
      return { data, text: `Removed the MCP "${data.name}".` };
    },
  },
  'tools list': {
    input: { maxArgs: 1, options: [] },
    usage: '<mcp>',
    help: 'Show the tools of an MCP',
    run: async (input: CommandInput): Promise<CommandResult<Tool[]>> => {
      const data = await input.api.list<Tool>(`${MCPS_PATH}/${(await findMcp(input)).id}/tools`);
      return {
        data,
        text: table(
          data.map(({ name, review }) => [name, review]),
          'This MCP has no tools yet.',
        ),
      };
    },
  },
  'tools pending': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Show new and changed tools that nobody has looked at yet',
    run: async (input: CommandInput): Promise<CommandResult<Tool[]>> => {
      const names = new Map((await listMcps(input)).map(({ id, name }) => [id, name]));
      const data = (await input.api.list<Tool>(TOOLS_PATH)).filter(({ review }) => review !== 'reviewed');
      const rows = data.map(({ mcpId, name, review }) => [names.get(mcpId) ?? mcpId, name, review]);
      return { data, text: table(rows, 'There is nothing to review.') };
    },
  },
  'tools review': {
    input: { maxArgs: 1, options: ['tool'] },
    usage: '<mcp> [--tool <name>]...',
    help: 'Mark new and changed tools as reviewed. It does not give access to them',
    run: async (input: CommandInput): Promise<CommandResult<Tool[]>> => {
      const tools = await input.api.list<Tool>(`${MCPS_PATH}/${(await findMcp(input)).id}/tools`);
      const wanted = input.options.tool?.map((name) => findOne(tools, 'tool', name)) ?? tools;
      const data: Tool[] = [];
      for (const { id } of wanted.filter(({ review }) => review !== 'reviewed')) {
        data.push(await input.api.call<Tool>('PATCH', `${TOOLS_PATH}/${id}`, { review: 'reviewed' }));
      }
      return { data, text: `Marked ${data.length} tools as reviewed.` };
    },
  },
};
