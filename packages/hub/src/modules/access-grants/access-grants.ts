import { isDeepStrictEqual } from 'node:util';
import type { Database } from '@exposemcp/hub/db/database.ts';
import type { Kysely } from 'kysely';
import {
  type McpAccess,
  readAccess,
  readGroups,
  readKnownGroupIds,
  readKnownMcps,
  saveGroups,
} from './access-grant-repository.ts';
import { accessGrantErrors } from './access-grants-errors.ts';

export interface AccessInput {
  mcpId: string;
  includeFutureTools: boolean;
  toolIds?: string[] | undefined;
}

/** Reads effective user grants in batches, uniting direct and group access. */
export async function readEffectiveUserAccess(db: Kysely<Database>, ids: string[]): Promise<Map<string, McpAccess[]>> {
  return readAssignedAccess(db, 'user', ids);
}

/** Combines saved grants in batches without resolving a credential's listed identity. */
export async function readAssignedAccess(
  db: Kysely<Database>,
  owner: 'user' | 'credential',
  ids: string[],
): Promise<Map<string, McpAccess[]>> {
  const direct = await readAccess(db, owner, ids);
  const memberships = await readGroups(db, owner, ids);
  const groups = await readAccess(db, 'group', [...new Set([...memberships.values()].flat())]);

  return new Map(
    ids.map((id) => [
      id,
      unionAccess([
        ...(direct.get(id) ?? []),
        ...(memberships.get(id) ?? []).flatMap((group) => groups.get(group) ?? []),
      ]),
    ]),
  );
}

/** Takes a snapshot of current tools when toolIds is omitted (BE-21, BE-59). */
export async function resolveAccess(
  db: Kysely<Database>,
  access: AccessInput[],
  field: string = 'access',
): Promise<McpAccess[]> {
  if (access.length === 0) {
    return [];
  }
  const ids = [...new Set(access.map(({ mcpId }) => mcpId))];
  if (ids.length !== access.length) {
    throw accessGrantErrors.duplicateMcp(field);
  }
  const known = await readKnownMcps(db, ids);
  return access.map(({ mcpId, includeFutureTools, toolIds }) => {
    const mcp = known.get(mcpId);
    if (!mcp) {
      throw accessGrantErrors.unknownMcp(field, mcpId);
    }
    const unknown = toolIds?.find((id) => !mcp.tools.has(id));
    if (unknown !== undefined) {
      throw accessGrantErrors.unknownTool(field, unknown);
    }
    if (!toolIds && mcp.tools.size === 0 && !includeFutureTools) {
      throw accessGrantErrors.noKnownTools(field, mcp.name);
    }
    return { mcpId, includeFutureTools, toolIds: [...new Set(toolIds ?? mcp.tools)] };
  });
}

/** Validates and replaces group assignments atomically with the parent's changes. */
export async function replaceGroups(
  db: Kysely<Database>,
  owner: 'user' | 'credential',
  id: string,
  groups: string[],
): Promise<void> {
  const ids = [...new Set(groups)];
  if (ids.length) {
    const known = await readKnownGroupIds(db, ids);
    const missing = ids.find((group) => !known.has(group));
    if (missing !== undefined) {
      throw accessGrantErrors.unknownMcpToolGroup(missing);
    }
  }
  await saveGroups(db, owner, id, ids);
}

/** Refuses a stale membership edit after the caller has locked the parent row. */
export async function checkExpectedGroups(
  db: Kysely<Database>,
  owner: 'user' | 'credential',
  id: string,
  expected: string[],
): Promise<void> {
  const saved = (await readGroups(db, owner, [id])).get(id) ?? [];
  if (!isDeepStrictEqual(saved.toSorted(), expected.toSorted())) {
    throw accessGrantErrors.resourceChanged();
  }
}

/** Merges direct and group access without a deny rule (BE-62). */
export function unionAccess(access: McpAccess[]): McpAccess[] {
  const mcps = new Map<string, { future: boolean; tools: Set<string> }>();
  for (const { mcpId, includeFutureTools, toolIds } of access) {
    const current = mcps.get(mcpId) ?? { future: false, tools: new Set<string>() };
    current.future ||= includeFutureTools;
    for (const id of toolIds) {
      current.tools.add(id);
    }
    mcps.set(mcpId, current);
  }
  return [...mcps].map(([mcpId, { future, tools }]) => ({ mcpId, includeFutureTools: future, toolIds: [...tools] }));
}
