import type { AccessGroupTable, Database } from '@exposemcp/hub/db/database.ts';
import type { ManagementActor } from '@exposemcp/hub/http/management-actor.ts';
import {
  type McpAccess,
  readAccess,
  replaceAccess,
} from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';
import { type AccessInput, resolveAccess } from '@exposemcp/hub/modules/access-grants/access-grants.ts';
import {
  checkAccessChange,
  lockGrantGroups,
  lockGrantUsers,
} from '@exposemcp/hub/modules/access-grants/grant-limits.ts';
import type { Kysely, Selectable } from 'kysely';

export interface AccessGroup {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  userCount: number;
  apiKeyCount: number;
  access: McpAccess[];
}

interface AccessGroupSave {
  id: string;
  isNew: boolean;
  name: string | undefined;
  now: string;
  access: AccessInput[] | undefined;
  checkAccess: ((saved: McpAccess[]) => void) | undefined;
  actor: ManagementActor;
}

/** Stores access group metadata and grants. */
export class AccessGroupRepository {
  private readonly db: Kysely<Database>;

  /** Uses the Hub database for access groups. */
  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /** Lists hydrated access groups or reads only the group with the given ID. */
  async list(id?: string): Promise<AccessGroup[]> {
    return this.read(this.db, id);
  }

  /** Removes the group and returns its previous row, if it existed. */
  async delete(id: string): Promise<Selectable<AccessGroupTable> | undefined> {
    return this.db.deleteFrom('access_groups').where('id', '=', id).returningAll().executeTakeFirst();
  }

  /** Updates the group row before checking and replacing grants in the same transaction. */
  async save({ id, isNew, name, now, access, checkAccess, actor }: AccessGroupSave): Promise<AccessGroup | undefined> {
    return this.db.transaction().execute(async (db) => {
      const limited = !actor.unlimited && access !== undefined;
      if (limited) {
        await lockGrantUsers(db, actor.listedUserId);
        await lockGrantGroups(db, actor.listedUserId, isNew ? [] : [id]);
      }
      const row = await (isNew
        ? db.insertInto('access_groups').values({ id, name: name!, created_at: now, updated_at: now })
        : db
            .updateTable('access_groups')
            .set({ ...(name !== undefined && { name }), updated_at: now })
            .where('id', '=', id)
      )
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        return undefined;
      }
      const before = !isNew && (checkAccess || limited) ? ((await readAccess(db, 'group', [id])).get(id) ?? []) : [];
      if (checkAccess) {
        // The row update above serializes PATCHes before they read their grants.
        checkAccess(before);
      }
      if (access !== undefined) {
        const after = await resolveAccess(db, access);
        await checkAccessChange(db, actor, before, after);
        await replaceAccess(db, 'group', id, after);
      }
      const [group] = await this.read(db, id);
      return group!;
    });
  }

  /** Counts assignments without multiplying user and key rows. */
  private async read(db: Kysely<Database>, id?: string): Promise<AccessGroup[]> {
    const query = db
      .selectFrom('access_groups as groups')
      .selectAll('groups')
      .select((eb) => [
        eb
          .selectFrom('user_access_groups')
          .select((sub) => sub.fn.countAll().as('count'))
          .whereRef('access_group_id', '=', 'groups.id')
          .as('userCount'),
        eb
          .selectFrom('credential_access_groups')
          .innerJoin('credentials', 'credentials.id', 'credential_access_groups.credential_id')
          .select((sub) => sub.fn.countAll().as('count'))
          .where('credentials.type', '=', 'api_key')
          .whereRef('access_group_id', '=', 'groups.id')
          .as('apiKeyCount'),
      ])
      .orderBy('name')
      .orderBy('id');
    const rows = await (id === undefined ? query : query.where('groups.id', '=', id)).execute();
    const access = await readAccess(
      db,
      'group',
      rows.map((row) => row.id),
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      userCount: Number(row.userCount),
      apiKeyCount: Number(row.apiKeyCount),
      access: access.get(row.id) ?? [],
    }));
  }
}
