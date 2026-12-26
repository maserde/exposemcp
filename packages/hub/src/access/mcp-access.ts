import { isDeepStrictEqual } from 'node:util';
import { type Kysely, sql } from 'kysely';
import type { Database } from '../db/database.ts';
import { TOOL_GRANT_INSERT_BATCH_ROWS } from './access-constants.ts';
import { mcpAccessErrors } from './access-errors.ts';

export interface McpAccess {
  mcpId: string;
  includeFutureTools: boolean;
  toolIds: string[];
}

export interface AccessInput {
  mcpId: string;
  includeFutureTools: boolean;
  toolIds?: string[] | undefined;
}

const owners = {
  credential: ['credential_mcps', 'credential_tools', 'credential_id'],
  user: ['user_mcps', 'user_tools', 'user_id'],
  group: ['access_group_mcps', 'access_group_tools', 'access_group_id'],
} as const;

type AccessOwner = keyof typeof owners;

/** Reads effective user grants in batches, uniting direct and group access. */
export async function readEffectiveUserAccess(db: Kysely<Database>, ids: string[]): Promise<Map<string, McpAccess[]>> {
  const direct = await readAccess(db, 'user', ids);
  const memberships = await readGroups(db, 'user', ids);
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
    throw mcpAccessErrors.duplicateMcp(field);
  }
  const rows = await db
    .selectFrom('mcps')
    .leftJoin('tools', 'tools.mcp_id', 'mcps.id')
    .select(['mcps.id', 'mcps.name', 'tools.id as toolId'])
    .where('mcps.id', 'in', ids)
    .orderBy('tools.name')
    .execute();
  const known = new Map<string, { name: string; tools: Set<string> }>();
  for (const { id, name, toolId } of rows) {
    const mcp = known.get(id) ?? { name, tools: new Set<string>() };
    if (toolId) {
      mcp.tools.add(toolId);
    }
    known.set(id, mcp);
  }
  return access.map(({ mcpId, includeFutureTools, toolIds }) => {
    const mcp = known.get(mcpId);
    if (!mcp) {
      throw mcpAccessErrors.unknownMcp(field, mcpId);
    }
    const unknown = toolIds?.find((id) => !mcp.tools.has(id));
    if (unknown !== undefined) {
      throw mcpAccessErrors.unknownTool(field, unknown);
    }
    if (!toolIds && mcp.tools.size === 0 && !includeFutureTools) {
      throw mcpAccessErrors.noKnownTools(field, mcp.name);
    }
    return { mcpId, includeFutureTools, toolIds: [...new Set(toolIds ?? mcp.tools)] };
  });
}

/** Reads MCP settings, including those with an explicitly empty tool list. */
export async function readAccess(
  db: Kysely<Database>,
  owner: AccessOwner,
  ids: string[],
): Promise<Map<string, McpAccess[]>> {
  const result = new Map<string, McpAccess[]>();
  if (!ids.length) {
    return result;
  }
  const [mcps, grants, key] = owners[owner];
  const mcpRows = await db
    .selectFrom(mcps)
    .select([sql.ref<string>(key).as('ownerId'), 'mcp_id', 'include_future_tools'])
    .where(sql.ref<string>(key), 'in', ids)
    .orderBy('mcp_id')
    .execute();
  const byOwner = new Map<string, Map<string, McpAccess>>();
  for (const { ownerId, mcp_id, include_future_tools } of mcpRows) {
    const byMcp = byOwner.get(ownerId) ?? new Map<string, McpAccess>();
    byMcp.set(mcp_id, { mcpId: mcp_id, includeFutureTools: include_future_tools === 1, toolIds: [] });
    byOwner.set(ownerId, byMcp);
  }
  const toolRows = await db
    .selectFrom(grants)
    .innerJoin('tools', 'tools.id', 'tool_id')
    .select([sql.ref<string>(key).as('ownerId'), 'tools.id', 'tools.mcp_id'])
    .where(sql.ref<string>(key), 'in', ids)
    .orderBy('tools.name')
    .orderBy('tools.id')
    .execute();
  for (const { ownerId, id, mcp_id } of toolRows) {
    byOwner.get(ownerId)?.get(mcp_id)?.toolIds.push(id);
  }
  for (const [id, byMcp] of byOwner) {
    result.set(id, [...byMcp.values()]);
  }
  return result;
}

/** Replaces grants inside the caller's transaction. */
export async function replaceAccess(
  db: Kysely<Database>,
  owner: AccessOwner,
  id: string,
  access: McpAccess[],
): Promise<void> {
  const [mcps, tools, key] = owners[owner];
  await db.deleteFrom(tools).where(sql.ref<string>(key), '=', id).execute();
  await db.deleteFrom(mcps).where(sql.ref<string>(key), '=', id).execute();
  await addAccess(db, owner, id, access);
}

/** Adds grants without overwriting an existing MCP's settings. */
export async function addAccess(
  db: Kysely<Database>,
  owner: AccessOwner,
  id: string,
  access: McpAccess[],
): Promise<void> {
  const [mcps, tools, key] = owners[owner];
  for (const { mcpId, includeFutureTools, toolIds } of access) {
    await db
      .insertInto(mcps)
      .values({ [key]: id, mcp_id: mcpId, include_future_tools: Number(includeFutureTools) })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    for (let start = 0; start < toolIds.length; start += TOOL_GRANT_INSERT_BATCH_ROWS) {
      const batch = toolIds.slice(start, start + TOOL_GRANT_INSERT_BATCH_ROWS);
      await db
        .insertInto(tools)
        .values(batch.map((tool_id) => ({ [key]: id, tool_id })))
        .onConflict((conflict) => conflict.doNothing())
        .execute();
    }
  }
}

/** Applies the future-tool opt-in only on first report (BE-21). */
export async function grantFutureTool(db: Kysely<Database>, mcpId: string, toolId: string): Promise<void> {
  for (const [mcps, tools, key] of Object.values(owners)) {
    await db
      .insertInto(tools)
      .columns([key as never, 'tool_id'])
      .expression(
        db
          .selectFrom(mcps)
          .select([sql.ref(key).as('owner_id'), sql.val(toolId).as('tool_id')])
          .where('mcp_id', '=', mcpId)
          .where('include_future_tools', '=', 1),
      )
      .execute();
  }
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
    const found = new Set(
      (await db.selectFrom('access_groups').select('id').where('id', 'in', ids).execute()).map(({ id }) => id),
    );
    const missing = ids.find((group) => !found.has(group));
    if (missing !== undefined) {
      throw mcpAccessErrors.unknownAccessGroup(missing);
    }
  }
  const table = owner === 'user' ? 'user_access_groups' : 'credential_access_groups';
  const key = owner === 'user' ? 'user_id' : 'credential_id';
  await db.deleteFrom(table).where(sql.ref<string>(key), '=', id).execute();
  if (ids.length) {
    await db
      .insertInto(table)
      .values(ids.map((access_group_id) => ({ [key]: id, access_group_id })))
      .execute();
  }
}

/** Batches group memberships for owner-facing responses. */
export async function readGroups(
  db: Kysely<Database>,
  owner: 'user' | 'credential',
  ids: string[],
): Promise<Map<string, string[]>> {
  const groups = new Map<string, string[]>();
  if (!ids.length) {
    return groups;
  }
  const table = owner === 'user' ? 'user_access_groups' : 'credential_access_groups';
  const key = owner === 'user' ? 'user_id' : 'credential_id';
  const rows = await db
    .selectFrom(table)
    .select([sql.ref<string>(key).as('ownerId'), 'access_group_id'])
    .where(sql.ref<string>(key), 'in', ids)
    .orderBy('access_group_id')
    .execute();
  for (const { ownerId, access_group_id } of rows) {
    const list = groups.get(ownerId) ?? [];
    list.push(access_group_id);
    groups.set(ownerId, list);
  }
  return groups;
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
    throw mcpAccessErrors.resourceChanged();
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
