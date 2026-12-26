import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { Logger } from 'pino';
import type { AccessGroupTable, Database } from '../db/database.ts';
import { HttpProblem } from '../http/problem.ts';
import { type AccessInput, readAccess, replaceAccess, resolveAccess } from './mcp-access.ts';

interface GroupInput {
  name?: string | undefined;
  access?: AccessInput[] | undefined;
}

/** Manages the named, reusable sets of grants in BE-62. */
export class AccessGroupService {
  readonly #db: Kysely<Database>;
  readonly #logger: Logger;

  constructor(db: Kysely<Database>, logger: Logger) {
    this.#db = db;
    this.#logger = logger;
  }

  async list() {
    return this.#read(this.#db);
  }

  async get(id: string) {
    const [group] = await this.#read(this.#db, id);
    if (!group) {
      throw notFound(id);
    }
    return group;
  }

  async create({ name, access }: GroupInput & { name: string }, requestId: string) {
    return this.#save({ name, access }, 'access_group_created', requestId);
  }

  async update(id: string, input: GroupInput, requestId: string) {
    return this.#save(input, 'access_group_changed', requestId, id);
  }

  /** Removes the group and its assignments via cascading foreign keys. */
  async delete(id: string, requestId: string): Promise<void> {
    const removed = await this.#db.deleteFrom('access_groups').where('id', '=', id).returningAll().executeTakeFirst();
    if (!removed) {
      throw notFound(id);
    }
    this.#log('access_group_removed', removed, [], requestId);
  }

  /** Saves metadata and grants in the same transaction. */
  async #save({ name, access }: GroupInput, event: string, requestId: string, id?: string) {
    const now = new Date().toISOString();
    const groupId = id ?? `agr_${randomUUID()}`;
    const group = await this.#db
      .transaction()
      .execute(async (db) => {
        const row = await (id === undefined
          ? db.insertInto('access_groups').values({ id: groupId, name: name!, created_at: now, updated_at: now })
          : db
              .updateTable('access_groups')
              .set({ ...(name !== undefined && { name }), updated_at: now })
              .where('id', '=', id)
        )
          .returningAll()
          .executeTakeFirst();
        if (!row) {
          throw notFound(groupId);
        }
        if (access !== undefined) {
          await replaceAccess(db, 'group', groupId, await resolveAccess(db, access));
        }
        const [result] = await this.#read(db, groupId);
        return result!;
      })
      .catch((error: unknown) => {
        const code = (error as { code?: string }).code;
        if (code === '23505' || code === 'SQLITE_CONSTRAINT_UNIQUE') {
          throw new HttpProblem(409, 'access_group_exists', `An access group named "${name}" already exists.`);
        }
        throw error;
      });
    this.#log(
      event,
      group,
      group.access.map(({ mcpId }) => mcpId),
      requestId,
    );
    return group;
  }

  /** Counts assignments without multiplying user and key rows. */
  async #read(db: Kysely<Database>, id?: string) {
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

  /** Logs owner changes without credentials or tool payloads. */
  #log(
    event: string,
    { id, name }: Pick<Selectable<AccessGroupTable>, 'id' | 'name'>,
    mcpIds: string[],
    requestId: string,
  ) {
    this.#logger.warn({ event, requestId, accessGroupId: id, name, mcpIds }, 'Changed an access group');
  }
}

function notFound(id: string): HttpProblem {
  return new HttpProblem(404, 'access_group_not_found', `There is no access group with the ID "${id}".`);
}
