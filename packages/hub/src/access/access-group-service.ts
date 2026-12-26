import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { LogEvent } from '@exposemcp/shared';
import type { Kysely, Selectable } from 'kysely';
import type { Logger } from 'pino';
import type { AccessGroupTable, Database } from '../db/database.ts';
import { databaseErrorCodes } from '../db/db-constants.ts';
import { accessLogEvents } from './access-constants.ts';
import { accessGroupErrors, mcpAccessErrors } from './access-errors.ts';
import { type AccessGroup, AccessGroupRepository } from './access-group-repository.ts';
import type { AccessInput, McpAccess } from './mcp-access.ts';

interface CreateAccessGroupInput extends GroupInput {
  name: string;
}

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
  private readonly groups: AccessGroupRepository;
  private readonly logger: Logger;

  constructor(db: Kysely<Database>, logger: Logger) {
    this.groups = new AccessGroupRepository(db);
    this.logger = logger;
  }

  async list(): Promise<AccessGroup[]> {
    return this.groups.list();
  }

  async get(id: string): Promise<AccessGroup> {
    const [group] = await this.groups.list(id);
    if (!group) {
      throw accessGroupErrors.accessGroupNotFound(id);
    }
    return group;
  }

  async create({ name, access }: CreateAccessGroupInput, requestId: string): Promise<AccessGroup> {
    return this.save({ name, access }, accessLogEvents.accessGroupCreated, requestId);
  }

  async update(id: string, input: GroupInput, requestId: string): Promise<AccessGroup> {
    return this.save(input, accessLogEvents.accessGroupChanged, requestId, id);
  }

  /** Removes the group and its assignments via cascading foreign keys. */
  async delete(id: string, requestId: string): Promise<void> {
    const removed = await this.groups.delete(id);
    if (!removed) {
      throw accessGroupErrors.accessGroupNotFound(id);
    }
    this.log(accessLogEvents.accessGroupRemoved, removed, [], requestId);
  }

  /** Saves metadata and grants in the same transaction. */
  private async save(
    { name, access, expectedAccess }: GroupInput,
    logEvent: LogEvent,
    requestId: string,
    existingId?: string,
  ): Promise<AccessGroup> {
    const now = new Date().toISOString();
    const id = existingId ?? `agr_${randomUUID()}`;
    const checkAccess =
      expectedAccess === undefined
        ? undefined
        : (saved: McpAccess[]): void => {
            if (!isDeepStrictEqual(orderedAccess(saved), orderedAccess(expectedAccess))) {
              throw mcpAccessErrors.resourceChanged();
            }
          };
    const group = await this.groups
      .save({ id, isNew: existingId === undefined, name, now, access, checkAccess })
      .catch((error: unknown) => {
        const code = (error as { code?: string }).code;
        if (code === databaseErrorCodes.postgresUniqueViolation || code === databaseErrorCodes.sqliteUniqueViolation) {
          throw accessGroupErrors.alreadyExists(name);
        }
        throw error;
      });
    if (!group) {
      throw accessGroupErrors.accessGroupNotFound(id);
    }
    this.log(
      logEvent,
      group,
      group.access.map(({ mcpId }) => mcpId),
      requestId,
    );
    return group;
  }

  /** Logs owner changes without credentials or tool payloads. */
  private log(
    logEvent: LogEvent,
    { id, name }: Pick<Selectable<AccessGroupTable>, 'id' | 'name'>,
    mcpIds: string[],
    requestId: string,
  ): void {
    this.logger.warn({ event: logEvent.event, requestId, accessGroupId: id, name, mcpIds }, logEvent.message);
  }
}
