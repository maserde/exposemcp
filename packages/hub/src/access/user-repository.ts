import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { Database, UserTable } from '../db/database.ts';

/** A person whose apps get access to these MCPs without waiting (BE-60). */
export interface User {
  id: string;
  /** Always lowercase. */
  email: string;
  mcpIds: string[];
  createdAt: string;
  updatedAt: string;
}

export class UserRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<User[]> {
    const rows = await this.#db.selectFrom('users').selectAll().orderBy('email').execute();
    return Promise.all(rows.map((row) => toUser(this.#db, row)));
  }

  async findById(id: string): Promise<User | null> {
    const row = await this.#db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toUser(this.#db, row) : null;
  }

  async hasMcp(mcpId: string): Promise<boolean> {
    const row = await this.#db.selectFrom('user_mcps').select('mcp_id').where('mcp_id', '=', mcpId).executeTakeFirst();
    return row !== undefined;
  }

  isAllowed(email: string, mcpId: string): Promise<boolean> {
    return isAllowed(this.#db, email, mcpId);
  }

  /** Returns null when the email is already on the list. */
  create(email: string, mcpIds: string[]): Promise<User | null> {
    return this.#db.transaction().execute(async (db) => {
      const now = new Date().toISOString();
      const row = await db
        .insertInto('users')
        .values({ id: `usr_${randomUUID()}`, email, created_at: now, updated_at: now })
        .onConflict((conflict) => conflict.column('email').doNothing())
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        return null;
      }
      await saveMcps(db, row.id, mcpIds);
      return toUser(db, row);
    });
  }

  /** Replaces the MCPs. The apps of this person also lose the MCPs that are no longer on the list. */
  update(id: string, mcpIds: string[]): Promise<User | null> {
    return this.#db.transaction().execute(async (db) => {
      const row = await db
        .updateTable('users')
        .set({ updated_at: new Date().toISOString() })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        return null;
      }
      const before = await toUser(db, row);
      const removed = before.mcpIds.filter((mcpId) => !mcpIds.includes(mcpId));
      const credentialIds = await findCredentialIds(db, row.email);
      if (removed.length > 0 && credentialIds.length > 0) {
        const tools = db.selectFrom('tools').select('id').where('mcp_id', 'in', removed);
        await db
          .deleteFrom('credential_tools')
          .where('credential_id', 'in', credentialIds)
          .where('tool_id', 'in', tools)
          .execute();
        await db
          .deleteFrom('credential_mcps')
          .where('credential_id', 'in', credentialIds)
          .where('mcp_id', 'in', removed)
          .execute();
      }
      await db.deleteFrom('user_mcps').where('user_id', '=', id).execute();
      await saveMcps(db, id, mcpIds);
      return toUser(db, row);
    });
  }

  /** Removes the person and blocks all their apps in one step. Returns the IDs of these apps. */
  delete(id: string): Promise<string[] | null> {
    return this.#db.transaction().execute(async (db) => {
      const row = await db.deleteFrom('users').where('id', '=', id).returning('email').executeTakeFirst();
      if (!row) {
        return null;
      }
      const credentialIds = await findCredentialIds(db, row.email);
      if (credentialIds.length > 0) {
        await db
          .updateTable('credentials')
          .set({ status: 'revoked', updated_at: new Date().toISOString() })
          .where('id', 'in', credentialIds)
          .execute();
      }
      return credentialIds;
    });
  }
}

/** Also used inside the transaction that gives an app access. */
export async function isAllowed(db: Kysely<Database>, email: string, mcpId: string): Promise<boolean> {
  const row = await db
    .selectFrom('users')
    .innerJoin('user_mcps', 'user_mcps.user_id', 'users.id')
    .select('users.id')
    .where('email', '=', email)
    .where('mcp_id', '=', mcpId)
    .executeTakeFirst();
  return row !== undefined;
}

/** Goes through the user ID, so it also finds apps that were saved before the person changed their email. */
async function findCredentialIds(db: Kysely<Database>, email: string): Promise<string[]> {
  const rows = await db
    .selectFrom('credentials')
    .select('id')
    .where('type', '=', 'oauth_grant')
    .where('user_id', 'in', (query) =>
      query
        .selectFrom('credentials')
        .select('user_id')
        .where('user_id', 'is not', null)
        .where((expression) => expression(expression.fn<string>('lower', ['user_email']), '=', email)),
    )
    .execute();
  return rows.map(({ id }) => id);
}

async function saveMcps(db: Kysely<Database>, id: string, mcpIds: string[]): Promise<void> {
  for (const mcpId of new Set(mcpIds)) {
    await db.insertInto('user_mcps').values({ user_id: id, mcp_id: mcpId }).execute();
  }
}

async function toUser(db: Kysely<Database>, row: Selectable<UserTable>): Promise<User> {
  const mcps = await db
    .selectFrom('user_mcps')
    .select('mcp_id')
    .where('user_id', '=', row.id)
    .orderBy('mcp_id')
    .execute();
  return {
    id: row.id,
    email: row.email,
    mcpIds: mcps.map(({ mcp_id }) => mcp_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
