import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AccessGroupTable, Database } from '@exposemcp/hub/db/database.ts';
import { databaseErrorCodes } from '@exposemcp/hub/db/db-constants.ts';
import type { ManagementActor } from '@exposemcp/hub/http/management-actor.ts';
import type { McpAccess } from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';
import type { AccessInput } from '@exposemcp/hub/modules/access-grants/access-grants.ts';
import { accessGrantErrors } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';
import type { LogEvent } from '@exposemcp/shared';
import type { Kysely, Selectable } from 'kysely';
import type { Logger } from 'pino';
import { type AccessGroup, AccessGroupRepository } from './access-group-repository.ts';
import { accessGroupLogEvents } from './access-groups-constants.ts';
import { accessGroupErrors } from './access-groups-errors.ts';

interface CreateAccessGroupInput extends GroupInput {
  name: string;
}

interface GroupInput {
  name?: string | undefined;
  access?: AccessInput[] | undefined;
  expectedAccess?: McpAccess[] | undefined;
}

/** Orders MCP and tool IDs for stable access comparisons without mutating the input. */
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

  /** Returns access groups with their grants and membership counts. */
  async list(): Promise<AccessGroup[]> {
    return this.groups.list();
  }

  /** Returns the access group and its grants or throws if it no longer exists. */
  async get(id: string): Promise<AccessGroup> {
    const [group] = await this.groups.list(id);
    if (!group) {
      throw accessGroupErrors.accessGroupNotFound(id);
    }
    return group;
  }

  /** Creates a named access group with the supplied MCP and tool grants. */
  async create(
    { name, access }: CreateAccessGroupInput,
    requestId: string,
    actor: ManagementActor,
  ): Promise<AccessGroup> {
    return this.save({ name, access }, accessGroupLogEvents.accessGroupCreated, requestId, actor);
  }

  /** Updates the grants inherited by group members, rejecting changes when the supplied snapshot is stale. */
  async update(id: string, input: GroupInput, requestId: string, actor: ManagementActor): Promise<AccessGroup> {
    return this.save(input, accessGroupLogEvents.accessGroupChanged, requestId, actor, id);
  }

  /** Removes the group and its assignments via cascading foreign keys. */
  async delete(id: string, requestId: string): Promise<void> {
    const removed = await this.groups.delete(id);
    if (!removed) {
      throw accessGroupErrors.accessGroupNotFound(id);
    }
    this.log(accessGroupLogEvents.accessGroupRemoved, removed, [], requestId);
  }

  /** Saves metadata and grants in the same transaction. */
  private async save(
    { name, access, expectedAccess }: GroupInput,
    logEvent: LogEvent,
    requestId: string,
    actor: ManagementActor,
    existingId?: string,
  ): Promise<AccessGroup> {
    const now = new Date().toISOString();
    const id = existingId ?? `agr_${randomUUID()}`;
    const checkAccess =
      expectedAccess === undefined
        ? undefined
        : (saved: McpAccess[]): void => {
            if (!isDeepStrictEqual(orderedAccess(saved), orderedAccess(expectedAccess))) {
              throw accessGrantErrors.resourceChanged();
            }
          };
    const group = await this.groups
      .save({ id, isNew: existingId === undefined, name, now, access, checkAccess, actor })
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
