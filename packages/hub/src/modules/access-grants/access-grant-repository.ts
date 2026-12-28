import type { Database } from '@exposemcp/hub/db/database.ts';
import { type Kysely, sql } from 'kysely';
import { TOOL_GRANT_INSERT_BATCH_ROWS } from './access-grants-constants.ts';

export interface McpAccess {
  mcpId: string;
  includeFutureTools: boolean;
  toolIds: string[];
}

export interface KnownMcp {
  name: string;
  tools: Set<string>;
}

const owners = {
  credential: ['credential_mcps', 'credential_tools', 'credential_id'],
  user: ['user_mcps', 'user_tools', 'user_id'],
  group: ['mcp_tool_group_mcps', 'mcp_tool_group_tools', 'mcp_tool_group_id'],
} as const;

type AccessOwner = keyof typeof owners;

/** Reads the names of MCPs and the tools that are known at this moment. */
export async function readKnownMcps(db: Kysely<Database>, ids: string[]): Promise<Map<string, KnownMcp>> {
  const rows = await db
    .selectFrom('mcps')
    .leftJoin('tools', 'tools.mcp_id', 'mcps.id')
    .select(['mcps.id', 'mcps.name', 'tools.id as toolId'])
    .where('mcps.id', 'in', ids)
    .orderBy('tools.name')
    .execute();
  const known = new Map<string, KnownMcp>();
  for (const { id, name, toolId } of rows) {
    const mcp = known.get(id) ?? { name, tools: new Set<string>() };
    if (toolId) {
      mcp.tools.add(toolId);
    }
    known.set(id, mcp);
  }
  return known;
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

/** Reads which of these MCP tool groups exist. */
export async function readKnownGroupIds(db: Kysely<Database>, ids: string[]): Promise<Set<string>> {
  const rows = await db.selectFrom('mcp_tool_groups').select('id').where('id', 'in', ids).execute();
  return new Set(rows.map(({ id }) => id));
}

/** Replaces the group assignments of a user or credential. The IDs must be unique and known. */
export async function saveGroups(
  db: Kysely<Database>,
  owner: 'user' | 'credential',
  id: string,
  ids: string[],
): Promise<void> {
  const table = owner === 'user' ? 'user_mcp_tool_groups' : 'credential_mcp_tool_groups';
  const key = owner === 'user' ? 'user_id' : 'credential_id';
  await db.deleteFrom(table).where(sql.ref<string>(key), '=', id).execute();
  if (ids.length) {
    await db
      .insertInto(table)
      .values(ids.map((mcp_tool_group_id) => ({ [key]: id, mcp_tool_group_id })))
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
  const table = owner === 'user' ? 'user_mcp_tool_groups' : 'credential_mcp_tool_groups';
  const key = owner === 'user' ? 'user_id' : 'credential_id';
  const rows = await db
    .selectFrom(table)
    .select([sql.ref<string>(key).as('ownerId'), 'mcp_tool_group_id'])
    .where(sql.ref<string>(key), 'in', ids)
    .orderBy('mcp_tool_group_id')
    .execute();
  for (const { ownerId, mcp_tool_group_id } of rows) {
    const list = groups.get(ownerId) ?? [];
    list.push(mcp_tool_group_id);
    groups.set(ownerId, list);
  }
  return groups;
}
