import type { GroupMemberAccess } from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import type { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import { relayErrors } from '@exposemcp/hub/modules/relays/relays-errors.ts';
import type { McpSummary, Tool } from '@exposemcp/shared';
import { mcpEndpointErrors } from './mcp-endpoint-errors.ts';

interface SingleAccess {
  relayId: string;
  logInputs: boolean;
  allows: (tool: string) => boolean;
}

interface GroupAccess {
  hostname: string;
  label: string | null;
  members: ReadonlyMap<string, GroupMemberAccess>;
}

export type ToolAccess = { mcpId: string; mcp: string } & (SingleAccess | GroupAccess);
type Reports = Pick<RelayConnections, 'isOnline' | 'mcps'>;

export interface ResolvedTool {
  mcpId: string;
  mcp: string;
  relayId: string | null;
  tool: string;
  allowed: boolean;
  logInputs: boolean;
}

/** Preserves the existing single-address errors for missing and unavailable MCPs. */
function requireReport(relays: Reports, relayId: string, mcp: string): McpSummary {
  if (!relays.isOnline(relayId)) {
    throw relayErrors.offline(relayId);
  }

  const summary = relays.mcps(relayId).find(({ name }) => name === mcp);
  if (!summary) {
    throw mcpEndpointErrors.mcpNotFound(relayId, mcp);
  }

  if (summary.status === 'offline') {
    throw mcpEndpointErrors.mcpOffline(mcp);
  }

  return summary;
}

/** Lists live definitions without mutating the Relay report or exposing unavailable group members. */
export function listTools(access: ToolAccess, relays: Reports): Tool[] {
  if (!('members' in access)) {
    return requireReport(relays, access.relayId, access.mcp).tools.filter(({ name }) => access.allows(name));
  }

  const tools: Tool[] = [];
  const reports = new Map<string, Map<string, McpSummary>>();
  for (const [prefix, member] of access.members) {
    if (!member.exposed || !member.tools.size || !relays.isOnline(member.relayId)) {
      continue;
    }

    let inventory = reports.get(member.relayId);
    if (!inventory) {
      inventory = new Map(relays.mcps(member.relayId).map((summary) => [summary.name, summary]));
      reports.set(member.relayId, inventory);
    }

    const summary = inventory.get(member.mcp);
    if (summary?.status !== 'online') {
      continue;
    }

    for (const tool of summary.tools) {
      if (member.tools.has(tool.name)) {
        tools.push({ ...tool, name: `${prefix}_${tool.name}` });
      }
    }
  }

  return tools.sort((left, right) => compareNames(left.name, right.name));
}

/** Orders public names independently of the host locale and Relay report order. */
function compareNames(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

/** Resolves the audit identity even for denied calls without consulting live Relay state. */
export function resolveTool(access: ToolAccess, name: string): ResolvedTool {
  const { mcpId, mcp } = access;
  if (!('members' in access)) {
    return {
      mcpId,
      mcp,
      relayId: access.relayId,
      tool: name,
      allowed: access.allows(name),
      logInputs: access.logInputs,
    };
  }

  const separator = name.indexOf('_');
  const member = separator > 0 ? access.members.get(name.slice(0, separator)) : undefined;
  if (!member) {
    return { mcpId, mcp, relayId: null, tool: name, allowed: false, logInputs: false };
  }

  const tool = name.slice(separator + 1);

  return {
    mcpId: member.mcpId,
    mcp: member.mcp,
    relayId: member.relayId,
    tool,
    allowed: member.exposed && member.tools.has(tool),
    logInputs: member.logInputs,
  };
}

/** Checks group permission before availability so denied callers cannot probe member state. */
export function checkedRelay(access: ToolAccess, name: string, target: ResolvedTool, relays: Reports): string {
  if (target.relayId === null || ('members' in access && !target.allowed)) {
    throw mcpEndpointErrors.toolNotFound(access.mcp, name);
  }

  const report = requireReport(relays, target.relayId, target.mcp);
  if (!target.allowed || !report.tools.some(({ name }) => name === target.tool)) {
    throw mcpEndpointErrors.toolNotFound(access.mcp, name);
  }

  return target.relayId;
}
