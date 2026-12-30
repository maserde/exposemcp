import { TOOLS_PATH } from '@exposemcp/hub/modules/mcps/mcps-constants.ts';
import type { McpToolGroup } from './access-options.ts';
import { MAX_LINK_TOOL_NAME_CHARS } from './cli-constants.ts';
import { type CommandInput, terminalText } from './command.ts';
import { listMcps, type Mcp, type Tool } from './mcp-commands.ts';

interface LinkWarningInput {
  group: McpToolGroup;
  mcps: Mcp[];
  tools: Tool[];
}

interface LinkWarningOptions {
  /** Only the command that turns the link on warns about a mixed group. */
  includeMixedGroup: boolean;
}

type AffectedCounts = Pick<McpToolGroup, 'userCount' | 'apiKeyCount' | 'clientCount'>;

/** Names a count with its singular or plural noun, or returns nothing when the count is zero. */
function countText(count: number, singular: string, plural: string): string | null {
  if (count === 0) {
    return null;
  }

  return `${count} ${count === 1 ? singular : plural}`;
}

/** Tells who has the group, so the owner sees the reach of a change before it is saved (BE-101). Null when nobody has it. */
export function affectedLine({ userCount, apiKeyCount, clientCount }: AffectedCounts): string | null {
  const parts = [
    countText(userCount, 'user', 'users'),
    countText(apiKeyCount, 'API key', 'API keys'),
    countText(clientCount, 'client', 'clients'),
  ].filter((part): part is string => part !== null);

  const last = parts.pop();
  if (last === undefined) {
    return null;
  }

  const listed = parts.length > 0 ? `${parts.join(', ')} and ${last}` : last;

  return `This change affects ${listed}.`;
}

/** Writes the affected line to stderr. No question and no waiting, because scripts use these commands. */
export function warnAboutAffected(counts: AffectedCounts): void {
  const line = affectedLine(counts);
  if (line !== null) {
    process.stderr.write(`${line}\n`);
  }
}

/** Names the hidden MCPs that the link leaves out, and the command that exposes one (BE-100). */
function hiddenMcpWarnings({ group, mcps }: LinkWarningInput): string[] {
  const names = group.hiddenMcpIds.map((id) => mcps.find((mcp) => mcp.id === id)?.name ?? 'removed MCP');
  if (names.length === 0) {
    return [];
  }

  return [
    `Warning: the link leaves out hidden MCPs: ${names.map(terminalText).join(', ')}. To expose one, run "hub mcps expose <mcp>".`,
  ];
}

/** Lists the full tool names (prefix, "_", tool) of the exposed MCPs of the group. */
function linkToolNames({ group, tools }: LinkWarningInput): string[] {
  const hidden = new Set(group.hiddenMcpIds);
  const toolNames = new Map(tools.map(({ id, name }) => [id, name]));
  const prefixes = new Map(group.prefixes.map(({ mcpId, prefix }) => [mcpId, prefix]));

  return group.access
    .filter(({ mcpId }) => !hidden.has(mcpId))
    .flatMap(({ mcpId, toolIds }) =>
      toolIds.flatMap((toolId) => {
        const name = toolNames.get(toolId);

        return name === undefined ? [] : [`${prefixes.get(mcpId) ?? ''}_${name}`];
      }),
    );
}

/** Shows the tool names that are too long for some AI apps. The Hub never shortens a name (BE-102). */
function longNameWarnings(input: LinkWarningInput): string[] {
  const names = linkToolNames(input).filter((name) => name.length > MAX_LINK_TOOL_NAME_CHARS);
  if (names.length === 0) {
    return [];
  }

  const command = `hub mcp-tool-groups link enable ${input.group.name} --prefix <mcp>=<prefix>`;

  return [
    `Warning: these tool names have more than ${MAX_LINK_TOOL_NAME_CHARS} characters: ${names.map(terminalText).join(', ')}. Some AI apps refuse them, and the Hub never shortens a name. Use a shorter prefix: ${command}.`,
  ];
}

/** Warns that text from one MCP can mislead the AI app into using a tool of another MCP (BE-100). */
function mixedGroupWarnings({ group }: LinkWarningInput): string[] {
  if (group.access.length < 2) {
    return [];
  }

  return [
    'Warning: this group has more than one MCP. Text from one MCP can mislead the AI app into using a tool of another MCP. Keep the group small.',
  ];
}

/** Builds the warnings of a link. A link that is off needs none. */
export function linkWarnings(input: LinkWarningInput, { includeMixedGroup }: LinkWarningOptions): string[] {
  if (!input.group.link.enabled) {
    return [];
  }

  return [
    ...hiddenMcpWarnings(input),
    ...longNameWarnings(input),
    ...(includeMixedGroup ? mixedGroupWarnings(input) : []),
  ];
}

/** Reads the MCPs and tools that the warnings need, only when the link is on. */
export async function readLinkWarnings(
  input: CommandInput,
  group: McpToolGroup,
  options: LinkWarningOptions,
): Promise<string[]> {
  if (!group.link.enabled) {
    return [];
  }

  const [mcps, tools] = await Promise.all([listMcps(input), input.api.list<Tool>(TOOLS_PATH)]);

  return linkWarnings({ group, mcps, tools }, options);
}
