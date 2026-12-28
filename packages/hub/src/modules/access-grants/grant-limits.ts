import type { Database } from '@exposemcp/hub/db/database.ts';
import type { ManagementActor } from '@exposemcp/hub/http/management-actor.ts';
import type { Kysely, Transaction } from 'kysely';
import { type McpAccess, readAccess, readGroups } from './access-grant-repository.ts';
import { readEffectiveUserAccess, unionAccess } from './access-grants.ts';
import { accessGrantErrors } from './access-grants-errors.ts';

/** Locks caller and affected user rows in ID order before any role, credential or group locks. */
export async function lockGrantUsers(
  db: Transaction<Database>,
  callerId: string,
  ...targetIds: string[]
): Promise<void> {
  for (const id of [...new Set([callerId, ...targetIds])].sort()) {
    await db
      .updateTable('users')
      .set((eb) => ({ updated_at: eb.ref('updated_at') }))
      .where('id', '=', id)
      .execute();
  }
}

/** Locks the groups involved in the check, including the caller's inherited access, in ID order. */
export async function lockGrantGroups(
  db: Transaction<Database>,
  callerId: string,
  groupIds: readonly string[],
  ...targetUserIds: string[]
): Promise<void> {
  const memberships = await readGroups(db, 'user', [...new Set([callerId, ...targetUserIds])]);
  const ids = [...new Set([...groupIds, ...[...memberships.values()].flat()])].sort();
  for (const id of ids) {
    await db
      .updateTable('mcp_tool_groups')
      .set((eb) => ({ updated_at: eb.ref('updated_at') }))
      .where('id', '=', id)
      .execute();
  }
}

/** Checks new MCPs, individual tools and future-tool opt-ins against the caller's effective access. */
export async function checkAccessChange(
  db: Kysely<Database>,
  actor: ManagementActor,
  before: McpAccess[],
  after: McpAccess[],
  required: McpAccess[] = [],
): Promise<void> {
  if (actor.unlimited) {
    return;
  }
  const previous = new Map(before.map((access) => [access.mcpId, access]));
  const additions = after.flatMap((access) => {
    const saved = previous.get(access.mcpId);
    const includeFutureTools = access.includeFutureTools && !saved?.includeFutureTools;
    const toolIds = access.toolIds.filter((id) => !saved?.toolIds.includes(id));
    return !saved || includeFutureTools || toolIds.length ? [{ mcpId: access.mcpId, includeFutureTools, toolIds }] : [];
  });
  const needed = unionAccess([...additions, ...required]);
  if (!needed.length) {
    return;
  }
  const own = (await readEffectiveUserAccess(db, [actor.listedUserId])).get(actor.listedUserId) ?? [];
  const held = new Map(own.map((grant) => [grant.mcpId, grant]));
  const missing = needed.flatMap((grant) => {
    const allowed = held.get(grant.mcpId);
    const includeFutureTools = grant.includeFutureTools && !allowed?.includeFutureTools;
    const toolIds = grant.toolIds.filter((id) => !allowed?.toolIds.includes(id));
    return !allowed || includeFutureTools || toolIds.length
      ? [{ mcpId: grant.mcpId, includeFutureTools, toolIds }]
      : [];
  });
  if (missing.length) {
    throw accessGrantErrors.accessNotHeld(missing);
  }
}

/** Checks direct changes separately from the full grants of newly assigned groups. */
export async function checkAccessWithGroups(
  db: Transaction<Database>,
  actor: ManagementActor,
  owner: 'user' | 'credential',
  id: string,
  access: McpAccess[] | undefined,
  mcpToolGroupIds: string[] | undefined,
): Promise<void> {
  if (actor.unlimited || (access === undefined && mcpToolGroupIds === undefined)) {
    return;
  }
  const oldGroups = (await readGroups(db, owner, [id])).get(id) ?? [];
  const newGroups = (mcpToolGroupIds ?? []).filter((group) => !oldGroups.includes(group));
  await lockGrantGroups(db, actor.listedUserId, newGroups);
  const groupAccess = await readAccess(db, 'group', newGroups);
  const oldDirect = access === undefined ? [] : ((await readAccess(db, owner, [id])).get(id) ?? []);
  await checkAccessChange(db, actor, oldDirect, access ?? [], [...groupAccess.values()].flat());
}
