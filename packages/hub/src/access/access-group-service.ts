import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { LogEvent } from '@exposemcp/shared';
import type { Kysely, Selectable } from 'kysely';
import type { Logger } from 'pino';
import type { AccessGroupTable, Database } from '../db/database.ts';
import { databaseErrorCodes } from '../db/db-constants.ts';
import { accessLogEvents } from './access-constants.ts';
import { accessGroupErrors, mcpAccessErrors } from './access-errors.ts';

import { type AccessInput, type McpAccess, readAccess, replaceAccess, resolveAccess } from './mcp-access.ts';

interface GroupInput {
  name?: string | undefined;
  access?: AccessInput[] | undefined;
  expectedAccess?: McpAccess[] | undefined;
}

/** Compares snapshots in a stable order without changing the inputs. */
function orderedAccess(access: McpAccess[]): McpAccess[] {
  return access
    .map(({ mcpId, includeFutureTools, toolIds }) => ({ mcpId, includeFutureTools, toolIds: toolIds.toSorted() }))
    .sort((a, b) => (a.mcpId < b.mcpId ? -1 : Number(a.mcpId > b.mcpId)));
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
      throw accessGroupErrors.accessGroupNotFound(id);
    }
    return group;
  }

  async create({ name, access }: GroupInput & { name: string }, requestId: string) {
    return this.#save({ name, access }, accessLogEvents.accessGroupCreated, requestId);
  }

  async update(id: string, input: GroupInput, requestId: string) {
    return this.#save(input, accessLogEvents.accessGroupChanged, requestId, id);
  }

  /** Removes the group and its assignments via cascading foreign keys. */
  async delete(id: string, requestId: string): Promise<void> {
    const removed = await this.#db.deleteFrom('access_groups').where('id', '=', id).returningAll().executeTakeFirst();
    if (!removed) {
      throw accessGroupErrors.accessGroupNotFound(id);
    }
    this.#log(accessLogEvents.accessGroupRemoved, removed, [], requestId);
  }

  /** Saves metadata and grants in the same transaction. */
  async #save({ name, access, expectedAccess }: GroupInput, logEvent: LogEvent, requestId: string, id?: string) {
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
          throw accessGroupErrors.accessGroupNotFound(groupId);
        }
        if (expectedAccess !== undefined) {
          // The row update above serializes PATCHes before they read their grants.
          const saved = (await readAccess(db, 'group', [groupId])).get(groupId) ?? [];
          if (!isDeepStrictEqual(orderedAccess(saved), orderedAccess(expectedAccess))) {
            throw mcpAccessErrors.resourceChanged();
          }
        }
        if (access !== undefined) {
          await replaceAccess(db, 'group', groupId, await resolveAccess(db, access));
        }
        const [result] = await this.#read(db, groupId);
        return result!;
      })
      .catch((error: unknown) => {
        const code = (error as { code?: string }).code;
        if (code === databaseErrorCodes.postgresUniqueViolation || code === databaseErrorCodes.sqliteUniqueViolation) {
          throw accessGroupErrors.alreadyExists(name);
        }
        throw error;
      });
    this.#log(
      logEvent,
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
    logEvent: LogEvent,
    { id, name }: Pick<Selectable<AccessGroupTable>, 'id' | 'name'>,
    mcpIds: string[],
    requestId: string,
  ) {
    this.#logger.warn({ event: logEvent.event, requestId, accessGroupId: id, name, mcpIds }, logEvent.message);
  }
}
