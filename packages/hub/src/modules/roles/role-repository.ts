import type { Database, RoleTable } from '@exposemcp/hub/db/database.ts';
import type { Kysely, Transaction } from 'kysely';
import type { Role } from './role-schemas.ts';

/** Stores role metadata and its saved (not implied) actions. */
export class RoleRepository {
  private readonly db: Kysely<Database>;

  /** Uses the Hub database. */
  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /** Reads roles and their user counts in one query, without multiplying user and action rows. */
  async list(id?: string, db: Kysely<Database> = this.db): Promise<Role[]> {
    let query = db
      .selectFrom('roles')
      .leftJoin('role_actions', 'role_actions.role_id', 'roles.id')
      .selectAll('roles')
      .select('role_actions.action')
      .select((eb) =>
        eb
          .selectFrom('users')
          .select((sub) => sub.fn.countAll().as('count'))
          .whereRef('users.role_id', '=', 'roles.id')
          .as('userCount'),
      )
      .orderBy('roles.name')
      .orderBy('roles.id')
      .orderBy('role_actions.action');
    if (id !== undefined) {
      query = query.where('roles.id', '=', id);
    }
    const roles = new Map<string, Role>();
    for (const row of await query.execute()) {
      const role = roles.get(row.id) ?? {
        id: row.id,
        name: row.name,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        actions: [],
        userCount: Number(row.userCount),
      };
      if (row.action !== null) {
        role.actions.push(row.action);
      }
      roles.set(row.id, role);
    }
    return [...roles.values()];
  }

  /** Locks the caller's assignment before a delegated role edit can inspect it. */
  async lockActorRole(db: Transaction<Database>, userId: string): Promise<string | null | undefined> {
    const user = await db
      .updateTable('users')
      .set((eb) => ({ updated_at: eb.ref('updated_at') }))
      .where('id', '=', userId)
      .returning('role_id')
      .executeTakeFirst();
    return user?.role_id;
  }

  /** Locks the role before reading its current actions and assignments in the same transaction. */
  async lock(db: Transaction<Database>, id: string): Promise<Role | undefined> {
    const row = await db
      .updateTable('roles')
      .set((eb) => ({ updated_at: eb.ref('updated_at') }))
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst();
    return row ? (await this.list(id, db))[0] : undefined;
  }

  /** Inserts a role without turning a duplicate name into a failed transaction. */
  async insert(db: Transaction<Database>, row: RoleTable): Promise<boolean> {
    return Boolean(
      await db
        .insertInto('roles')
        .values(row)
        .onConflict((conflict) => conflict.column('name').doNothing())
        .returning('id')
        .executeTakeFirst(),
    );
  }

  /** Updates the already locked role's metadata. */
  async update(db: Transaction<Database>, id: string, name: string, now: string): Promise<void> {
    await db.updateTable('roles').set({ name, updated_at: now }).where('id', '=', id).execute();
  }

  /** Replaces saved actions for the already locked role. */
  async replaceActions(db: Transaction<Database>, id: string, actions: readonly string[]): Promise<void> {
    await db.deleteFrom('role_actions').where('role_id', '=', id).execute();
    await db
      .insertInto('role_actions')
      .values(actions.map((action) => ({ role_id: id, action })))
      .execute();
  }

  /** Deletes an unassigned role; the database cascades its action rows. */
  async delete(db: Transaction<Database>, id: string): Promise<void> {
    await db.deleteFrom('roles').where('id', '=', id).execute();
  }
}
