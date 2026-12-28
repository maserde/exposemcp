import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Database } from '@exposemcp/hub/db/database.ts';
import { databaseErrorCodes } from '@exposemcp/hub/db/db-constants.ts';
import { actionSchema, expandSavedActions } from '@exposemcp/hub/http/actions.ts';
import type { ManagementActor } from '@exposemcp/hub/http/management-actor.ts';
import type { LogEvent } from '@exposemcp/shared';
import type { Kysely, Transaction } from 'kysely';
import type { Logger } from 'pino';
import { RoleRepository } from './role-repository.ts';
import type { CreateRoleInput, Role, UpdateRoleInput } from './role-schemas.ts';
import { roleLogEvents } from './roles-constants.ts';
import { roleErrors } from './roles-errors.ts';

/** Manages roles without allowing delegates to grant or change actions they do not hold. */
export class RoleService {
  private readonly roles: RoleRepository;
  private readonly db: Kysely<Database>;
  private readonly logger: Logger;

  /** Shares the Hub database and app logger. */
  constructor(db: Kysely<Database>, logger: Logger) {
    this.db = db;
    this.roles = new RoleRepository(db);
    this.logger = logger;
  }

  /** Returns roles in stable order for pagination. */
  list(): Promise<Role[]> {
    return this.roles.list();
  }

  /** Returns a role by ID or rejects an unknown ID. */
  async get(id: string): Promise<Role> {
    const [role] = await this.roles.list(id);
    if (!role) {
      throw roleErrors.notFound(id);
    }
    return role;
  }

  /** Checks the proposed permissions and saves the role and actions atomically. */
  async create(input: CreateRoleInput, actor: ManagementActor, requestId: string): Promise<Role> {
    const { name } = input;
    const id = `rol_${randomUUID()}`;
    const now = new Date().toISOString();
    const actions = [...new Set(input.actions)].sort();
    const role = await this.db.transaction().execute(async (db) => {
      requireHeldActions(actor, actions);
      if (!(await this.roles.insert(db, { id, name, created_at: now, updated_at: now }))) {
        throw roleErrors.alreadyExists(name);
      }
      await this.roles.replaceActions(db, id, actions);
      return { id, name, actions, userCount: 0, createdAt: now, updatedAt: now };
    });
    this.log(roleLogEvents.created, id, requestId);
    return role;
  }

  /** Locks the caller assignment and role before checking both versions of the permissions. */
  async update(id: string, input: UpdateRoleInput, actor: ManagementActor, requestId: string): Promise<Role> {
    const role = await this.db.transaction().execute(async (db) => {
      if (!actor.unlimited && (await this.roles.lockActorRole(db, actor.listedUserId)) === id) {
        throw roleErrors.ownRoleChange();
      }
      const saved = await this.lockAndRequireHeld(db, id, actor);
      const actions = input.actions === undefined ? saved.actions : [...new Set(input.actions)].sort();
      requireHeldActions(actor, actions);
      if (
        input.expectedActions !== undefined &&
        !isDeepStrictEqual(saved.actions.toSorted(), input.expectedActions.toSorted())
      ) {
        throw roleErrors.resourceChanged();
      }
      const name = input.name ?? saved.name;
      const updatedAt = new Date().toISOString();
      try {
        await this.roles.update(db, id, name, updatedAt);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === databaseErrorCodes.postgresUniqueViolation || code === databaseErrorCodes.sqliteUniqueViolation) {
          throw roleErrors.alreadyExists(name);
        }
        throw error;
      }
      if (input.actions !== undefined) {
        await this.roles.replaceActions(db, id, actions);
      }
      return { ...saved, name, actions, updatedAt };
    });
    this.log(roleLogEvents.changed, id, requestId);
    return role;
  }

  /** Refuses to delete roles with missing permissions or any active assignments. */
  async delete(id: string, actor: ManagementActor, requestId: string): Promise<void> {
    await this.db.transaction().execute(async (db) => {
      const role = await this.lockAndRequireHeld(db, id, actor);
      if (role.userCount > 0) {
        throw roleErrors.inUse(role.userCount);
      }
      await this.roles.delete(db, id);
    });
    this.log(roleLogEvents.removed, id, requestId);
  }

  /** Checks current and proposed user roles under the same locks as role edits. */
  async checkUserRoles(
    db: Transaction<Database>,
    actor: ManagementActor,
    currentRoleId: string | null,
    proposedRoleId: string | null = null,
  ): Promise<void> {
    // Consistent ordering avoids a cycle when assignments simultaneously swap two roles.
    const roleIds = [currentRoleId, proposedRoleId].filter((id) => id !== null);
    for (const id of [...new Set(roleIds)].sort()) {
      await this.lockAndRequireHeld(db, id, actor, proposedRoleId);
    }
  }

  /** Rejects unknown roles or ones whose expanded actions exceed the actor's rights. */
  private async lockAndRequireHeld(
    db: Transaction<Database>,
    id: string,
    actor: ManagementActor,
    proposedRoleId: string | null = null,
  ): Promise<Role> {
    const role = await this.roles.lock(db, id);
    if (!role) {
      throw id === proposedRoleId ? roleErrors.unknownAssignmentRole(id) : roleErrors.notFound(id);
    }
    requireHeldActions(actor, role.actions);
    return role;
  }

  /** Emits the role change after the database transaction commits. */
  private log(event: LogEvent, roleId: string, requestId: string): void {
    this.logger.info({ event: event.event, roleId, requestId }, event.message);
  }
}

/** Refuses delegation of both unheld known actions and unknown saved actions. */
function requireHeldActions(actor: ManagementActor, actions: readonly string[]): void {
  if (actor.unlimited) {
    return;
  }
  const unknown = actions.filter((action) => !actionSchema.safeParse(action).success);
  const unheld = expandSavedActions(actions).filter((action) => !actor.actions.includes(action));
  const missing = [...new Set([...unknown, ...unheld])].sort();
  if (missing.length > 0) {
    throw roleErrors.actionNotHeld(missing);
  }
}
