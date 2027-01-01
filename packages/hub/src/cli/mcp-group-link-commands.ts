import { MCP_TOOL_GROUPS_PATH } from '@exposemcp/hub/modules/mcp-tool-groups/mcp-tool-groups-constants.ts';
import type { McpToolGroup } from './access-options.ts';
import { cliErrors } from './cli-errors.ts';
import { type Command, type CommandInput, type CommandResult, findOne } from './command.ts';
import { listMcps, type Mcp } from './mcp-commands.ts';
import { readLinkWarnings } from './mcp-group-link-warnings.ts';
import { findGroup } from './mcp-tool-group-commands.ts';

interface PrefixChange {
  mcpId: string;
  /** Null sets the MCP name again. */
  prefix: string | null;
}

/** Splits one --prefix value at its last "=" and resolves the MCP, which must be in the group. */
function readPrefix(value: string, group: McpToolGroup, mcps: Mcp[]): PrefixChange {
  const separator = value.lastIndexOf('=');
  if (separator < 1) {
    throw cliErrors.invalidGroupPrefix();
  }

  const mcp = findOne(mcps, 'MCP', value.slice(0, separator));
  if (!group.access.some(({ mcpId }) => mcpId === mcp.id)) {
    throw cliErrors.mcpNotInGroup(mcp.name, group.name);
  }

  const prefix = value.slice(separator + 1);

  return { mcpId: mcp.id, prefix: prefix === '' ? null : prefix };
}

/** Builds the one request that turns the link on and saves the optional slug, label and prefixes together. */
function enableRequest(options: CommandInput['options'], prefixes: PrefixChange[]): object {
  const { slug, label } = options;

  return {
    link: { enabled: true, ...(slug !== undefined && { slug }) },
    // An empty text removes the label.
    ...(label !== undefined && { label: label === '' ? null : label }),
    ...(prefixes.length > 0 && { prefixes }),
  };
}

/** Turns the link on or changes its label and prefixes, then shows the address and the warnings (BE-100). */
async function enableLink(input: CommandInput): Promise<CommandResult<McpToolGroup>> {
  const group = await findGroup(input);
  const mcps = await listMcps(input);
  const prefixes = (input.options.prefix ?? []).map((value) => readPrefix(value, group, mcps));

  const data = await input.api.call<McpToolGroup>(
    'PATCH',
    `${MCP_TOOL_GROUPS_PATH}/${group.id}`,
    enableRequest(input.options, prefixes),
  );
  const warnings = await readLinkWarnings(input, data, { includeMixedGroup: true });

  return {
    data,
    text: `The link of the MCP tool group "${data.name}" is on.\nAddress: ${data.link.url}`,
    warnings,
  };
}

/** Turns the link off. The group, its access and its saved address stay. */
async function disableLink(input: CommandInput): Promise<CommandResult<McpToolGroup>> {
  const group = await findGroup(input);
  const data = await input.api.call<McpToolGroup>('PATCH', `${MCP_TOOL_GROUPS_PATH}/${group.id}`, {
    link: { enabled: false },
  });

  return {
    data,
    text: `The link of the MCP tool group "${data.name}" is off. The group and all access stay.`,
  };
}

export const mcpGroupLinkCommands: Record<string, Command> = {
  'mcp-tool-groups link enable': {
    args: [['<group>', 'MCP tool group name or ID']],
    options: ['slug', 'label', 'prefix'],
    details:
      'The link never gives access. A caller sees only tools that are in the group and allowed for the caller.\nSeparate several prefixes with commas, as in --prefix grafana=gf,datagrip=db. An empty prefix, as in --prefix grafana=, uses the MCP name again.\nWhile the link is on, --slug cannot change the address. Turn the link off first.',
    help: 'Turn on the public link of an MCP tool group and show its address',
    run: enableLink,
  },
  'mcp-tool-groups link disable': {
    args: [['<group>', 'MCP tool group name or ID']],
    help: 'Turn off the public link of an MCP tool group. The group and all access stay',
    run: disableLink,
  },
};
