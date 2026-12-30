import type { Database, McpToolGroupTable } from '@exposemcp/hub/db/database.ts';
import type { ManagementActor } from '@exposemcp/hub/http/management-actor.ts';
import { mcpResourceUrl } from '@exposemcp/hub/http/mcp-address.ts';
import {
  type McpAccess,
  readAccess,
  replaceAccess,
} from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';
import { type AccessInput, resolveAccess } from '@exposemcp/hub/modules/access-grants/access-grants.ts';
import { accessGrantErrors } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';
import {
  checkAccessChange,
  lockGrantGroups,
  lockGrantUsers,
} from '@exposemcp/hub/modules/access-grants/grant-limits.ts';
import type { Kysely, Selectable } from 'kysely';
import type { GroupSettings, McpToolGroupResponse } from './mcp-tool-group-schemas.ts';
import { mcpToolGroupErrors } from './mcp-tool-groups-errors.ts';

export type McpToolGroup = McpToolGroupResponse;
type LinkState = Pick<Selectable<McpToolGroupTable>, 'name' | 'link_enabled' | 'link_hostname'>;

interface GroupMember {
  groupId: string;
  mcpId: string;
  name: string;
  exposed: number;
  prefix: string | null;
}

interface McpToolGroupSave {
  label: GroupSettings['label'];
  hostname: string | undefined;
  enabled: boolean | undefined;
  prefixes: GroupSettings['prefixes'];
  id: string;
  isNew: boolean;
  name: string | undefined;
  now: string;
  access: AccessInput[] | undefined;
  checkAccess: ((saved: McpAccess[]) => void) | undefined;
  actor: ManagementActor;
}

/** Stores MCP tool group metadata and grants. */
export class McpToolGroupRepository {
  private readonly db: Kysely<Database>;

  /** Uses the Hub database for MCP tool groups. */
  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /** Lists hydrated MCP tool groups or reads only the group with the given ID. */
  async list(id?: string): Promise<McpToolGroup[]> {
    return this.read(this.db, id);
  }

  /** Reads only the fields needed to resolve a requested address. */
  async linkState(id: string): Promise<LinkState | undefined> {
    return this.db
      .selectFrom('mcp_tool_groups')
      .select(['name', 'link_enabled', 'link_hostname'])
      .where('id', '=', id)
      .executeTakeFirst();
  }

  /** Removes the group and returns its previous row, if it existed. */
  async delete(id: string): Promise<Selectable<McpToolGroupTable> | undefined> {
    return this.db.deleteFrom('mcp_tool_groups').where('id', '=', id).returningAll().executeTakeFirst();
  }

  /** Reads the addresses of all enabled links with one query. A disabled link needs no address (BE-100). */
  async listEnabledHostnames(): Promise<string[]> {
    const rows = await this.db
      .selectFrom('mcp_tool_groups')
      .select('link_hostname')
      .where('link_enabled', '=', 1)
      .where('link_hostname', 'is not', null)
      .orderBy('link_hostname')
      .execute();

    return rows.map((row) => row.link_hostname!);
  }

  /** Updates the group row before checking and replacing grants in the same transaction. */
  async save(input: McpToolGroupSave): Promise<McpToolGroup | undefined> {
    const { id, isNew, name, now, access, actor, label, hostname, enabled } = input;

    return this.db.transaction().execute(async (db) => {
      const limited = !actor.unlimited && access !== undefined;
      if (limited) {
        await lockGrantUsers(db, actor.listedUserId);
        await lockGrantGroups(db, actor.listedUserId, isNew ? [] : [id]);
      }

      const row = await (isNew
        ? db.insertInto('mcp_tool_groups').values({ id, name: name!, created_at: now, updated_at: now })
        : db
            .updateTable('mcp_tool_groups')
            .set({
              ...(name !== undefined && { name }),
              ...(label !== undefined && { label }),
              ...(hostname !== undefined && { link_hostname: hostname }),
              ...(enabled !== undefined && { link_enabled: Number(enabled) }),
              updated_at: now,
            })
            .where('id', '=', id)
      )
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        return undefined;
      }

      await this.saveAccess(db, input, limited);
      await this.savePrefixes(db, input);

      const [group] = await this.read(db, id);
      if (group?.link.enabled) {
        checkPrefixes(group.prefixes);
      }

      return group!;
    });
  }

  /** Compares the snapshot after taking the parent lock and keeps delegate limits on access changes. */
  private async saveAccess(db: Kysely<Database>, input: McpToolGroupSave, limited: boolean): Promise<void> {
    const { isNew, checkAccess, id, access, actor } = input;
    const before = !isNew && (checkAccess || limited) ? ((await readAccess(db, 'group', [id])).get(id) ?? []) : [];
    checkAccess?.(before);

    if (access !== undefined) {
      const after = await resolveAccess(db, access);
      await checkAccessChange(db, actor, before, after);
      await replaceAccess(db, 'group', id, after);
    }
  }

  /** Drops departed members and replaces only explicitly supplied overrides. */
  private async savePrefixes(db: Kysely<Database>, { id, access, prefixes }: McpToolGroupSave): Promise<void> {
    const remove = db.deleteFrom('mcp_tool_group_prefixes').where('mcp_tool_group_id', '=', id);
    if (access !== undefined) {
      const retained = db.selectFrom('mcp_tool_group_mcps').select('mcp_id').where('mcp_tool_group_id', '=', id);
      await remove.where('mcp_id', 'not in', retained).execute();
    }

    if (!prefixes?.length) {
      return;
    }

    const ids = prefixes.map(({ mcpId }) => mcpId);
    if (new Set(ids).size !== ids.length) {
      throw accessGrantErrors.duplicateMcp('prefixes');
    }

    const members = await readMembers(db, [id]);
    const names = new Map(members.map(({ mcpId, name }) => [mcpId, name]));
    const overrides = prefixes.flatMap(({ mcpId, prefix }) => {
      const name = names.get(mcpId);
      if (name === undefined) {
        throw mcpToolGroupErrors.notInGroup(mcpId);
      }

      if (prefix === null || prefix === name) {
        return [];
      }

      return [{ mcp_tool_group_id: id, mcp_id: mcpId, prefix }];
    });

    await remove.where('mcp_id', 'in', ids).execute();
    if (overrides.length) {
      await db.insertInto('mcp_tool_group_prefixes').values(overrides).execute();
    }
  }

  /** Counts users, keys and clients independently in one query for all groups. */
  private async read(db: Kysely<Database>, id?: string): Promise<McpToolGroup[]> {
    const query = db
      .selectFrom('mcp_tool_groups as groups')
      .selectAll('groups')
      .select((eb) => [
        eb
          .selectFrom('user_mcp_tool_groups')
          .select((sub) => sub.fn.countAll().as('count'))
          .whereRef('mcp_tool_group_id', '=', 'groups.id')
          .as('userCount'),
        eb
          .selectFrom('credential_mcp_tool_groups')
          .innerJoin('credentials', 'credentials.id', 'credential_mcp_tool_groups.credential_id')
          .select((sub) => sub.fn.countAll().as('count'))
          .where('credentials.type', '=', 'api_key')
          .whereRef('mcp_tool_group_id', '=', 'groups.id')
          .as('apiKeyCount'),
        eb
          .selectFrom('credential_mcp_tool_groups')
          .innerJoin('credentials', 'credentials.id', 'credential_mcp_tool_groups.credential_id')
          .select((sub) => sub.fn.countAll().as('count'))
          .where('credentials.type', '=', 'oauth_grant')
          .whereRef('mcp_tool_group_id', '=', 'groups.id')
          .as('clientCount'),
      ])
      .orderBy('name')
      .orderBy('id');
    const rows = await (id === undefined ? query : query.where('groups.id', '=', id)).execute();
    if (!rows.length) {
      return [];
    }

    const ids = rows.map((row) => row.id);
    const access = await readAccess(db, 'group', ids);
    const members = Map.groupBy(await readMembers(db, ids), (member) => member.groupId);

    return rows.map((row) => ({
      ...linkDetails(row, members.get(row.id) ?? []),
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      userCount: Number(row.userCount),
      apiKeyCount: Number(row.apiKeyCount),
      clientCount: Number(row.clientCount),
      access: access.get(row.id) ?? [],
    }));
  }
}

/** Reads each membership once, including hidden MCPs and optional overrides for this group only. */
async function readMembers(db: Kysely<Database>, ids: string[]): Promise<GroupMember[]> {
  return db
    .selectFrom('mcp_tool_group_mcps as members')
    .innerJoin('mcps', 'mcps.id', 'members.mcp_id')
    .leftJoin('mcp_tool_group_prefixes as overrides', (join) =>
      join
        .onRef('overrides.mcp_tool_group_id', '=', 'members.mcp_tool_group_id')
        .onRef('overrides.mcp_id', '=', 'members.mcp_id'),
    )
    .select([
      'members.mcp_tool_group_id as groupId',
      'mcps.id as mcpId',
      'mcps.name',
      'mcps.exposed',
      'overrides.prefix',
    ])
    .where('members.mcp_tool_group_id', 'in', ids)
    .orderBy('members.mcp_id')
    .execute();
}

/** Projects effective prefixes without losing the reserved address of a disabled link. */
function linkDetails(
  row: Selectable<McpToolGroupTable>,
  members: GroupMember[],
): Pick<McpToolGroup, 'label' | 'link' | 'prefixes' | 'hiddenMcpIds'> {
  const hostname = row.link_hostname;

  return {
    label: row.label,
    link: { enabled: row.link_enabled === 1, hostname, url: hostname ? mcpResourceUrl(hostname) : null },
    prefixes: members.map(({ mcpId, name, prefix }) => ({ mcpId, prefix: prefix ?? name })),
    hiddenMcpIds: members.filter(({ exposed }) => !exposed).map(({ mcpId }) => mcpId),
  };
}

/** Rejects duplicate effective prefixes before the transaction can commit. */
function checkPrefixes(prefixes: McpToolGroup['prefixes']): void {
  const used = new Set<string>();
  for (const { prefix } of prefixes) {
    if (used.has(prefix)) {
      throw mcpToolGroupErrors.prefixNotUnique(prefix);
    }

    used.add(prefix);
  }
}
