import { randomUUID } from 'node:crypto';
import type { Database, UserTable } from '@exposemcp/hub/db/database.ts';
import { databaseErrorCodes } from '@exposemcp/hub/db/db-constants.ts';
import type { ManagementActor } from '@exposemcp/hub/http/management-actor.ts';
import type { LoginIdentity } from '@exposemcp/hub/integrations/login-provider.ts';
import {
  type McpAccess,
  readAccess,
  readGroups,
  replaceAccess,
} from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';
import {
  checkExpectedGroups,
  readAssignedAccess,
  readEffectiveUserAccess,
  replaceGroups,
  unionAccess,
} from '@exposemcp/hub/modules/access-grants/access-grants.ts';
import { checkAccessWithGroups, lockGrantUsers } from '@exposemcp/hub/modules/access-grants/grant-limits.ts';
import { type Expression, type Kysely, type Selectable, type SelectQueryBuilder, sql, type Transaction } from 'kysely';

export type ListedUserIdentity = Pick<User, 'id' | 'email' | 'createdAt'>;

export interface EffectiveUserTool {
  id: string;
  name: string;
  mcpId: string;
  sources: ToolSource[];
}

export interface CreatedUser extends User {
  replacedAccess: ReplacedAccess[];
}

type SavedEmailClients = SelectQueryBuilder<
  Database & { app: Database['credentials'] },
  'app',
  Pick<Selectable<Database['credentials']>, 'user_id'>
>;

export interface User {
  id: string;
  email: string;
  name: string | null;
  pictureUrl: string | null;
  roleId: string | null;
  mcpIds: string[];
  mcpToolGroupIds: string[];
  access: McpAccess[];
  createdAt: string;
  updatedAt: string;
}

export interface UserChange {
  access?: McpAccess[] | undefined;
  mcpToolGroupIds?: string[] | undefined;
  expectedMcpToolGroupIds?: string[] | undefined;
}

interface InvitationRecipient {
  email: string;
  loginUserId: string | null;
}

type CheckUserRole = (db: Transaction<Database>, roleId: string | null) => Promise<void>;

interface LinkedConsoleIdentity extends ListedUserIdentity {
  customRole: { id: string; name: string } | null;
  savedActions: string[];
}

interface LoginCandidate {
  id: string;
  loginUserId: string | null;
  createdAt: string;
}

interface ReplacedAccess {
  clientId: string;
  mcpId: string;
  toolIds: string[];
}

export type ToolSource = { type: 'direct' } | { type: 'mcp_tool_group'; mcpToolGroupId: string };

/** Stores the list of people whose clients follow user access (BE-60, BE-62). */
export class UserRepository {
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /** Returns listed users with their access, ordered by email. */
  async list(): Promise<User[]> {
    return toUsers(this.db, await this.db.selectFrom('users').selectAll().orderBy('email').execute());
  }

  /** Reads only the fields exposed on the signed-in person's profile. */
  findOwnProfile(
    id: string,
    userId: string,
  ): Promise<Pick<User, 'id' | 'email' | 'name' | 'pictureUrl' | 'createdAt'> | undefined> {
    return this.db
      .selectFrom('users')
      .select(['id', 'email', 'name', 'picture_url as pictureUrl', 'created_at as createdAt'])
      .where('id', '=', id)
      .where('login_user_id', '=', userId)
      .executeTakeFirst();
  }

  /** Returns the combined direct and group grants of a listed person. */
  async effectiveAccess(id: string): Promise<McpAccess[]> {
    return (await readEffectiveUserAccess(this.db, [id])).get(id) ?? [];
  }

  /** Reads the owner's list entry, not a login account. */
  async findById(id: string): Promise<User | null> {
    const row = await this.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();

    return row ? (await toUsers(this.db, [row]))[0]! : null;
  }

  /** Resolves the recipient and checks the locked assignment before any invitation is sent. */
  findInvitationRecipient(id: string, check: CheckUserRole): Promise<InvitationRecipient | undefined> {
    return this.db.transaction().execute(async (db) => {
      const row = await lockUser(db, id);
      if (!row) {
        return undefined;
      }

      await check(db, row.role_id);

      return { email: row.email, loginUserId: row.login_user_id };
    });
  }

  /** Loads account linkage, role metadata and saved actions in a single request snapshot. */
  async findConsoleIdentity(loginUserId: string): Promise<LinkedConsoleIdentity | undefined> {
    const rows = await this.db
      .selectFrom('users')
      .leftJoin('roles', 'roles.id', 'users.role_id')
      .leftJoin('role_actions', 'role_actions.role_id', 'roles.id')
      .select([
        'users.id',
        'users.email',
        'users.created_at as createdAt',
        'roles.id as roleId',
        'roles.name as roleName',
        'role_actions.action',
      ])
      .where('users.login_user_id', '=', loginUserId)
      .execute();

    const first = rows[0];
    if (!first) {
      return undefined;
    }

    return {
      id: first.id,
      email: first.email,
      createdAt: first.createdAt,
      customRole: first.roleId !== null && first.roleName !== null ? { id: first.roleId, name: first.roleName } : null,
      savedActions: rows.flatMap(({ action }) => (action === null ? [] : [action])),
    };
  }

  /** An existing link remains authoritative even when the provider email changes (BE-65). */
  findLinked(loginUserId: string): Promise<ListedUserIdentity | undefined> {
    return this.db
      .selectFrom('users')
      .select(['id', 'email', 'created_at as createdAt'])
      .where('login_user_id', '=', loginUserId)
      .executeTakeFirst();
  }

  /** Finds the single list entry for a verified login email and its current account link. */
  findLoginCandidate(email: string): Promise<LoginCandidate | undefined> {
    return this.db
      .selectFrom('users')
      .select(['id', 'login_user_id as loginUserId', 'created_at as createdAt'])
      .where('email', '=', email)
      .executeTakeFirst();
  }

  /** Updates a linked account profile only when the supplied values differ. */
  async updateProfile(
    id: string,
    loginUserId: string,
    { name, pictureUrl }: Pick<LoginIdentity, 'name' | 'pictureUrl'>,
  ): Promise<void> {
    await this.db
      .updateTable('users')
      .set({ name, picture_url: pictureUrl, updated_at: new Date().toISOString() })
      .where('id', '=', id)
      .where('login_user_id', '=', loginUserId)
      .where((eb) => eb.or([eb('name', 'is distinct from', name), eb('picture_url', 'is distinct from', pictureUrl)]))
      .execute();
  }

  /** Captures candidates before login so a removed entry cannot be linked later. */
  unlinked(loginUserId?: string, email?: string): Promise<ListedUserIdentity[]> {
    const db = this.db;

    return db
      .selectFrom('users')
      .select(['id', 'email', 'created_at as createdAt'])
      .where('login_user_id', 'is', null)
      .$if(email !== undefined, (query) => query.where('email', '=', email!))
      .$if(loginUserId !== undefined, (query) =>
        query.where((eb) =>
          eb.exists(clientsWithSavedEmail(db, eb.ref('users.email')).where('app.user_id', '=', loginUserId!)),
        ),
      )
      .execute();
  }

  /** Saves the first verified link; a concurrent save or removal cannot overwrite it. */
  async link(
    id: string,
    loginUserId: string,
    name: string | null,
    pictureUrl: string | null,
  ): Promise<ListedUserIdentity | undefined> {
    try {
      return await this.db.transaction().execute(async (db) => {
        const linked = await db
          .updateTable('users')
          .set({ login_user_id: loginUserId, name, picture_url: pictureUrl, updated_at: new Date().toISOString() })
          .where('id', '=', id)
          .where('login_user_id', 'is', null)
          .returning(['id', 'email', 'created_at as createdAt'])
          .executeTakeFirst();

        if (linked) {
          // Serialize with changes by the owner before clearing old grants for every app of this account.
          const clients = await db
            .updateTable('credentials')
            .set((eb) => ({ updated_at: eb.ref('updated_at') }))
            .where('type', '=', 'oauth_grant')
            .where('user_id', '=', loginUserId)
            .returning('id')
            .execute();

          await clearClientAccess(
            db,
            clients.map(({ id }) => id),
          );
        }

        return linked;
      });
    } catch (error) {
      // Another candidate can only win if it has already linked this exact account.
      if (
        (error as { code?: string }).code === databaseErrorCodes.postgresUniqueViolation ||
        (error as { code?: string }).code === databaseErrorCodes.sqliteUniqueViolation
      ) {
        if (await this.findLinked(loginUserId)) {
          return undefined;
        }
      }

      throw error;
    }
  }

  /** Creates the list entry and replaces existing client grants in the same transaction. */
  create(
    email: string,
    change: UserChange,
    ownerId: string | null,
    actor: ManagementActor,
  ): Promise<CreatedUser | null> {
    return this.db.transaction().execute(async (db) => {
      if (!actor.unlimited) {
        await lockGrantUsers(db, actor.listedUserId);
      }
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
      const ids = await lockCredentialIds(db, row, ownerId);
      await checkAccessWithGroups(db, actor, 'user', row.id, change.access, change.mcpToolGroupIds);
      await saveUserAccess(db, row.id, change);
      const [user] = await toUsers(db, [row]);
      const groups = await readAccess(db, 'group', user!.mcpToolGroupIds);
      const effective = unionAccess([...user!.access, ...groups.values()].flat());
      const allowed = new Set(effective.flatMap(({ toolIds }) => toolIds));
      const old = await readAssignedAccess(db, 'credential', ids);
      const replacedAccess = [...old].flatMap(([credentialId, access]) =>
        access.flatMap(({ mcpId, toolIds }) => {
          const lost = toolIds.filter((id) => !allowed.has(id));
          return lost.length ? [{ clientId: credentialId, mcpId, toolIds: lost }] : [];
        }),
      );
      await clearClientAccess(db, ids);
      return { ...user!, replacedAccess };
    });
  }

  /** Updates a listed user's access transactionally and returns null if the user is absent. */
  update(id: string, change: UserChange, check: CheckUserRole, actor: ManagementActor): Promise<User | null> {
    return this.db.transaction().execute(async (db) => {
      if (!actor.unlimited && (change.access !== undefined || change.mcpToolGroupIds !== undefined)) {
        await lockGrantUsers(db, actor.listedUserId, id);
      }
      const row = await db
        .updateTable('users')
        .set({ updated_at: new Date().toISOString() })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        return null;
      }
      await check(db, row.role_id);
      if (change.expectedMcpToolGroupIds !== undefined) {
        await checkExpectedGroups(db, 'user', id, change.expectedMcpToolGroupIds);
      }
      await checkAccessWithGroups(db, actor, 'user', id, change.access, change.mcpToolGroupIds);
      await saveUserAccess(db, id, change);
      return (await toUsers(db, [row]))[0]!;
    });
  }

  /** Removes the person and blocks their existing apps in one transaction. */
  delete(id: string, ownerId: string | null, check: CheckUserRole): Promise<string[] | null> {
    return this.db.transaction().execute(async (db) => {
      const target = await lockUser(db, id);
      if (!target) {
        return null;
      }

      await check(db, target.role_id);

      const row = await db
        .deleteFrom('users')
        .where('id', '=', id)
        .returning(['id', 'email', 'login_user_id'])
        .executeTakeFirst();
      if (!row) {
        return null;
      }

      const ids = await lockCredentialIds(db, row, ownerId);
      if (ids.length) {
        await db
          .updateTable('credentials')
          .set({ status: 'revoked', updated_at: new Date().toISOString() })
          .where('id', 'in', ids)
          .execute();
      }

      return ids;
    });
  }

  /** Locks the target, checks its old and new roles, then writes the assignment. */
  assignRole(id: string, roleId: string | null, check: CheckUserRole): Promise<User | null> {
    return this.db.transaction().execute(async (db) => {
      const row = await lockUser(db, id);
      if (!row) {
        return null;
      }
      await check(db, row.role_id);
      const updated = await db
        .updateTable('users')
        .set({ role_id: roleId, updated_at: new Date().toISOString() })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return (await toUsers(db, [updated]))[0]!;
    });
  }

  /** Reads each tool once with all of its direct and inherited sources. */
  async tools(id: string): Promise<EffectiveUserTool[]> {
    const direct = this.db
      .selectFrom('user_tools')
      .select(['tool_id', sql<string | null>`null`.as('groupId')])
      .where('user_id', '=', id);
    const inherited = this.db
      .selectFrom('user_mcp_tool_groups as membership')
      .innerJoin('mcp_tool_group_tools as grants', 'grants.mcp_tool_group_id', 'membership.mcp_tool_group_id')
      .select(['tool_id', 'membership.mcp_tool_group_id as groupId'])
      .where('user_id', '=', id);
    const rows = await this.db
      .selectFrom(direct.unionAll(inherited).as('sources'))
      .innerJoin('tools', 'tools.id', 'sources.tool_id')
      .select(['tools.id', 'tools.name', 'tools.mcp_id as mcpId', 'groupId'])
      .orderBy('tools.name')
      .orderBy('tools.id')
      .orderBy('groupId')
      .execute();
    const tools = new Map<string, { id: string; name: string; mcpId: string; sources: ToolSource[] }>();
    for (const { groupId, ...tool } of rows) {
      const item = tools.get(tool.id) ?? { ...tool, sources: [] };
      if (groupId === null) {
        item.sources.unshift({ type: 'direct' });
      } else {
        item.sources.push({ type: 'mcp_tool_group', mcpToolGroupId: groupId });
      }
      tools.set(tool.id, item);
    }
    return [...tools.values()];
  }
}

/** Clears both sources of client access when a listed user takes over. */
async function clearClientAccess(db: Kysely<Database>, ids: string[]): Promise<void> {
  if (ids.length) {
    await db.deleteFrom('credential_mcp_tool_groups').where('credential_id', 'in', ids).execute();
    await db.deleteFrom('credential_tools').where('credential_id', 'in', ids).execute();
    await db.deleteFrom('credential_mcps').where('credential_id', 'in', ids).execute();
  }
}

/** The saved email of any OAuth app identifies the same login account for legacy grants (BE-62). */
export function clientsWithSavedEmail(db: Kysely<Database>, email: Expression<string>): SavedEmailClients {
  return db
    .selectFrom('credentials as app')
    .select('app.user_id')
    .where('app.type', '=', 'oauth_grant')
    .where((eb) => eb(eb.fn<string>('lower', ['app.user_email']), '=', email));
}

/** Locks candidate apps in ID order and rechecks links before changing any of them. */
async function lockCredentialIds(
  db: Transaction<Database>,
  { id: entryId, email, login_user_id: loginUserId }: Pick<Selectable<UserTable>, 'id' | 'email' | 'login_user_id'>,
  ownerId: string | null,
): Promise<string[]> {
  const candidates = db
    .selectFrom('credentials')
    .select('id')
    .where('type', '=', 'oauth_grant')
    .$if(ownerId !== null, (query) => query.where('user_id', '!=', ownerId!))
    .where((eb) =>
      eb.or([
        ...(loginUserId ? [eb('user_id', '=', loginUserId)] : []),
        eb('user_id', 'in', clientsWithSavedEmail(db, eb.val(email))),
      ]),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('users')
            .select('users.id')
            .whereRef('users.login_user_id', '=', 'credentials.user_id')
            .where('users.id', '!=', entryId),
        ),
      ),
    )
    .orderBy('id');

  const ids = (await candidates.execute()).map(({ id }) => id);
  if (ids.length === 0) {
    return [];
  }

  for (const id of ids) {
    await db
      .updateTable('credentials')
      .set((eb) => ({ updated_at: eb.ref('updated_at') }))
      .where('id', '=', id)
      .execute();
  }

  // Linking a user also locks these credentials. Check again in case linking committed while we waited.
  return (await candidates.where('credentials.id', 'in', ids).execute()).map(({ id }) => id);
}

/** Replaces supplied direct grants or MCP tool group memberships, leaving omitted fields unchanged. */
async function saveUserAccess(db: Kysely<Database>, id: string, change: UserChange): Promise<void> {
  if (change.access !== undefined) {
    await replaceAccess(db, 'user', id, change.access);
  }
  if (change.mcpToolGroupIds !== undefined) {
    await replaceGroups(db, 'user', id, change.mcpToolGroupIds);
  }
}

/** Acquires the target user lock without changing its timestamp or assignment. */
function lockUser(db: Transaction<Database>, id: string): Promise<Selectable<UserTable> | undefined> {
  return db
    .updateTable('users')
    .set((eb) => ({ updated_at: eb.ref('updated_at') }))
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst();
}

/** Assembles responses from batched direct grants and memberships. */
async function toUsers(db: Kysely<Database>, rows: Selectable<UserTable>[]): Promise<User[]> {
  const ids = rows.map(({ id }) => id);
  const access = await readAccess(db, 'user', ids);
  const groups = await readGroups(db, 'user', ids);
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    name: row.name,
    pictureUrl: row.picture_url,
    roleId: row.role_id,
    mcpIds: (access.get(row.id) ?? []).map(({ mcpId }) => mcpId),
    access: access.get(row.id) ?? [],
    mcpToolGroupIds: groups.get(row.id) ?? [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}
