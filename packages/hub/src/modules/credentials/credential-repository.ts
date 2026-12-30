import { randomUUID } from 'node:crypto';
import type { CredentialTable, Database } from '@exposemcp/hub/db/database.ts';
import type { ManagementActor } from '@exposemcp/hub/http/management-actor.ts';
import {
  addAccess,
  type McpAccess,
  readAccess,
  readGroups,
  replaceAccess,
} from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';
import {
  checkExpectedGroups,
  readEffectiveUserAccess,
  replaceGroups,
} from '@exposemcp/hub/modules/access-grants/access-grants.ts';
import { accessGrantErrors } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';
import {
  checkAccessChange,
  checkAccessWithGroups,
  lockGrantGroups,
  lockGrantUsers,
} from '@exposemcp/hub/modules/access-grants/grant-limits.ts';
import { clientsWithSavedEmail } from '@exposemcp/hub/modules/users/user-repository.ts';
import {
  type Expression,
  type ExpressionBuilder,
  type Kysely,
  type Nullable,
  type Selectable,
  type SelectQueryBuilder,
  type SqlBool,
  sql,
  type Transaction,
} from 'kysely';
import { canRemember, isOwnerClient, type OwnerIdentity } from './client-app.ts';
import { isClientDisconnected } from './client-connection.ts';
import { CREDENTIAL_ID_PREFIX } from './credentials-constants.ts';
import { credentialErrors } from './credentials-errors.ts';

export interface GroupMemberAccess {
  mcpId: string;
  mcp: string;
  relayId: string;
  exposed: boolean;
  logInputs: boolean;
  tools: Set<string>;
}

export type AccessIdentity = Omit<CredentialCallAccess, 'name' | 'allowedToolNames' | 'hasCredentialMcpGrant'>;

interface GroupCallAccess extends AccessIdentity {
  linkId: string | null;
  members: Map<string, GroupMemberAccess>;
}

export interface CredentialCallAccess {
  allowedToolNames: string[];
  disconnectedAt: string | null;
  lastUsedAt: string | null;
  hasCredentialMcpGrant: SqlBool;
  listedEmail: string | null;
  listedId: string | null;
  name: string | null;
  requiresLink: SqlBool;
  status: CredentialStatus;
}

export type { McpAccess } from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';

export type CredentialType = CredentialTable['type'];
export type CredentialStatus = CredentialTable['status'];

export interface CredentialMetadata {
  id: string;
  type: CredentialType;
  name: string;
  status: CredentialStatus;
  keyHint: string | null;
  expiresAt: string | null;
  userId: string | null;
  userEmail: string | null;
  clientId: string | null;
  redirectUris: string[];
  requestedMcpId: string | null;
  /** New registrations of the same app use this access too (BE-46). */
  rememberApp: boolean;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  disconnectedAt: string | null;
}

export interface Credential extends CredentialMetadata {
  access: McpAccess[];
  mcpToolGroupIds: string[];
  listedUserId: string | null;
}

export interface NewApiKey {
  name: string;
  keyHash: string;
  keyHint: string;
  expiresAt: string;
  access: McpAccess[];
  mcpToolGroupIds?: string[] | undefined;
}

export interface NewClient {
  name: string;
  userId: string;
  userEmail: string | null;
  clientId: string;
  redirectUris: string[];
  requestedMcpId: string | null;
  listedUserId?: string | undefined;
}

export interface CredentialChange {
  expectedMcpToolGroupIds?: string[] | undefined;
  name?: string | undefined;
  status?: CredentialStatus | undefined;
  rememberApp?: boolean | undefined;
  access?: McpAccess[] | undefined;
  mcpToolGroupIds?: string[] | undefined;
}

export interface GroupAdmission {
  groupId: string;
  hostname: string;
}

interface ConsentTool {
  id: string;
  name: string;
  exposed: number;
  prefix: string | null;
  mcp: string;
}

export interface Admission {
  mcpId: string;
  toolIds: string[];
}

type NewRow = Omit<CredentialTable, 'id' | 'created_at' | 'updated_at' | 'last_used_at' | 'disconnected_at'>;

const emptyRow = {
  key_hash: null,
  key_hint: null,
  expires_at: null,
  user_id: null,
  user_email: null,
  client_id: null,
  redirect_uris: null,
  requested_mcp_id: null,
};

export type OwnClient = Pick<CredentialMetadata, 'id' | 'name' | 'status' | 'lastUsedAt' | 'createdAt'>;

export interface SignedInUser {
  listedUserId: string;
  userId: string;
}

interface DisconnectCandidate extends SignedInUser {
  id: string;
  disconnectedAt: string | null;
}

export class CredentialRepository {
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /** Returns credentials of one type in creation order, with listed-user access resolved when applicable. */
  async list(type: CredentialType, ownerId: string | null = null): Promise<Credential[]> {
    const rows = await this.db
      .selectFrom('credentials')
      .selectAll()
      .where('type', '=', type)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return hydrate(this.db, rows, ownerId);
  }

  /** Returns connected OAuth clients belonging to the current login account. */
  async listOwnClients({ userId, listedUserId }: SignedInUser): Promise<OwnClient[]> {
    const rows = await this.db
      .selectFrom('credentials')
      .select([
        'id',
        'name',
        'status',
        'created_at as createdAt',
        'last_used_at as lastUsedAt',
        'disconnected_at as disconnectedAt',
      ])
      .where('type', '=', 'oauth_grant')
      .where('user_id', '=', userId)
      .where((eb) =>
        eb.exists(
          eb.selectFrom('users').select('id').where('id', '=', listedUserId).where('login_user_id', '=', userId),
        ),
      )
      .orderBy('created_at')
      .orderBy('id')
      .execute();

    return rows.filter((row) => !isClientDisconnected(row));
  }

  /** Reads a credential only when it belongs to the current listed account. */
  async findOwnClient({ userId, listedUserId }: SignedInUser, id: string): Promise<CredentialMetadata | null> {
    const row = await this.db
      .selectFrom('credentials')
      .selectAll()
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .where('type', '=', 'oauth_grant')
      .where((eb) =>
        eb.exists(
          eb.selectFrom('users').select('id').where('id', '=', listedUserId).where('login_user_id', '=', userId),
        ),
      )
      .executeTakeFirst();

    return row ? toMetadata(row) : null;
  }

  /** Reads all remembered registrations for this exact client and account. */
  async registrationIds(id: string, userId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom('credential_clients')
      .select('client_id')
      .where('credential_id', '=', id)
      .where('user_id', '=', userId)
      .execute();
    return rows.map(({ client_id }) => client_id);
  }

  /** Shares the conditional cutoff and all registration revocations in one transaction. */
  async disconnectWithGrants(
    candidate: DisconnectCandidate,
    clientId: string | null,
    endLogins: (registrations: Set<string>, transaction: Transaction<Database>) => Promise<void>,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (transaction) => {
      const credentials = new CredentialRepository(transaction);
      if (!(await credentials.disconnect(candidate))) {
        return false;
      }

      const registrations = new Set(await credentials.registrationIds(candidate.id, candidate.userId));
      if (clientId !== null) {
        registrations.add(clientId);
      }

      await endLogins(registrations, transaction);

      return true;
    });
  }

  /** Sets the cutoff only if the same listed client is still eligible to disconnect. */
  async disconnect({ id, userId, listedUserId, disconnectedAt }: DisconnectCandidate): Promise<boolean> {
    const { numUpdatedRows } = await this.db
      .updateTable('credentials')
      .set({ disconnected_at: new Date().toISOString() })
      .where('id', '=', id)
      .where('type', '=', 'oauth_grant')
      .where('user_id', '=', userId)
      .where('status', '!=', 'revoked')
      .where('disconnected_at', 'is not distinct from', disconnectedAt)
      .where((eb) =>
        eb.exists(
          eb.selectFrom('users').select('id').where('id', '=', listedUserId).where('login_user_id', '=', userId),
        ),
      )
      .executeTakeFirst();

    return numUpdatedRows > 0n;
  }

  /** Returns a credential with its access, or null when the ID is absent. */
  async findById(id: string, ownerId: string | null = null): Promise<Credential | null> {
    const row = await this.findWhere({ id });
    return row ? (await hydrate(this.db, [row], ownerId))[0]! : null;
  }

  /** Returns the API key record and its access, or null if its hash is unknown. */
  async findByKeyHash(keyHash: string): Promise<Credential | null> {
    const row = await this.findWhere({ key_hash: keyHash });
    return row ? (await hydrate(this.db, [row]))[0]! : null;
  }

  /** Finds a key without hydrating its direct grants or group assignments. */
  async findKeyMetadata(keyHash: string): Promise<CredentialMetadata | null> {
    const row = await this.findWhere({ key_hash: keyHash });
    return row ? toMetadata(row) : null;
  }

  /** Resolves the original client or a remembered registration, returning null if neither exists. */
  async findClient(userId: string, clientId: string): Promise<CredentialMetadata | null> {
    const direct = await this.findWhere({ user_id: userId, client_id: clientId });
    if (direct) {
      return toMetadata(direct);
    }
    const registration = await this.db
      .selectFrom('credential_clients')
      .select('credential_id')
      .where('user_id', '=', userId)
      .where('client_id', '=', clientId)
      .executeTakeFirst();
    const registered = registration && (await this.findWhere({ id: registration.credential_id }));
    return registered ? toMetadata(registered) : null;
  }

  /** Orders all OAuth clients so the latest matching change decides registration access. */
  async listRegistrationCandidates(userId: string): Promise<CredentialMetadata[]> {
    const rows = await this.db
      .selectFrom('credentials')
      .selectAll()
      .where('user_id', '=', userId)
      .where('type', '=', 'oauth_grant')
      .orderBy('updated_at', 'desc')
      .orderBy('id', 'asc')
      .execute();

    return rows.map(toMetadata);
  }

  /** Associates a client registration with a credential without replacing an existing association. */
  async addRegistration(credentialId: string, userId: string, clientId: string): Promise<void> {
    await this.db
      .insertInto('credential_clients')
      .values({ credential_id: credentialId, user_id: userId, client_id: clientId })
      .onConflict((conflict) => conflict.columns(['user_id', 'client_id']).doNothing())
      .execute();
  }

  /** Creates an active API key and saves its direct grants and MCP tool groups in one transaction. */
  createApiKey(
    { name, keyHash, keyHint, expiresAt, access, mcpToolGroupIds }: NewApiKey,
    actor: ManagementActor,
  ): Promise<Credential> {
    return this.db.transaction().execute(async (db) => {
      if (!actor.unlimited) {
        await lockGrantUsers(db, actor.listedUserId);
      }
      const created = await insertCredential(db, {
        ...emptyRow,
        type: 'api_key',
        status: 'active',
        name,
        key_hash: keyHash,
        key_hint: keyHint,
        expires_at: expiresAt,
      });
      await checkAccessWithGroups(db, actor, 'credential', created.id, access, mcpToolGroupIds);
      await addAccess(db, 'credential', created.id, access);
      if (mcpToolGroupIds !== undefined) {
        await replaceGroups(db, 'credential', created.id, mcpToolGroupIds);
      }
      return (await hydrate(db, [created]))[0]!;
    });
  }

  /** Commits the first registration only if its activation also succeeds. */
  createAdmittedClient(input: NewClient, admission: Admission | null): Promise<CredentialMetadata> {
    return this.db.transaction().execute(async (transaction) => {
      const credentials = new CredentialRepository(transaction);
      const client = await credentials.createPendingClient(input);

      let admitted: CredentialMetadata | null;
      if (input.listedUserId === undefined) {
        if (!admission) {
          throw credentialErrors.credentialAccessDenied();
        }

        admitted = await credentials.admit(client.id, admission);
      } else {
        if (!input.userEmail) {
          throw credentialErrors.credentialAccessDenied();
        }

        admitted = await credentials.admitListed(client.id, input.listedUserId, input.userEmail);
      }

      if (!admitted) {
        throw credentialErrors.credentialAccessDenied();
      }

      return admitted;
    });
  }

  /** Reuses the registration transaction or starts one for a standalone credential change. */
  private admissionTransaction<Result>(change: (db: Kysely<Database>) => Promise<Result>): Promise<Result> {
    if (this.db.isTransaction) {
      return change(this.db);
    }

    return this.db.transaction().execute(change);
  }

  /** Saves the row of a new app inside the registration transaction. It has no access until it is admitted (BE-09, BE-62). */
  createPendingClient({
    name,
    userId,
    userEmail,
    clientId,
    redirectUris,
    requestedMcpId,
    listedUserId,
  }: NewClient): Promise<CredentialMetadata> {
    return this.admissionTransaction(async (db) => {
      if (listedUserId !== undefined) {
        // Serialize with removal so a concurrent first registration cannot be left behind as pending (BE-60).
        const listed = await db
          .updateTable('users')
          .set((eb) => ({ login_user_id: eb.ref('login_user_id') }))
          .where('id', '=', listedUserId)
          .where('login_user_id', '=', userId)
          .returning('id')
          .executeTakeFirst();
        if (!listed) {
          throw credentialErrors.credentialAccessDenied();
        }
      }

      return toMetadata(
        await insertCredential(db, {
          ...emptyRow,
          type: 'oauth_grant',
          status: 'pending',
          name,
          user_id: userId,
          user_email: userEmail,
          client_id: clientId,
          redirect_uris: JSON.stringify(redirectUris),
          requested_mcp_id: requestedMcpId,
        }),
      );
    });
  }

  /** Updates the credential and its grants atomically, returning null for an absent ID. */
  async update(
    id: string,
    change: CredentialChange,
    actor: ManagementActor,
    owner: OwnerIdentity | null = null,
  ): Promise<Credential | null> {
    const { name, status, rememberApp, expectedMcpToolGroupIds } = change;
    const ownerId = owner?.ownerUserId ?? null;
    const hasChanges =
      name !== undefined || status !== undefined || change.access !== undefined || change.mcpToolGroupIds !== undefined;

    return this.db.transaction().execute(async (db) => {
      if (!actor.unlimited) {
        await checkCredentialChange(db, id, change, owner, actor);
      }

      // A compatibility-only PATCH must not make an older client win redirect recognition.
      if (rememberApp !== undefined && !hasChanges && expectedMcpToolGroupIds === undefined) {
        return new CredentialRepository(db).findById(id, ownerId);
      }

      let update = db
        .updateTable('credentials')
        .set({
          ...(name !== undefined && { name }),
          ...(status !== undefined && { status }),
          updated_at: new Date().toISOString(),
        })
        .where('id', '=', id);

      // A revoke that commits after the service read must still win against activation.
      if (status === 'active') {
        update = update.where((eb) => eb.or([eb('type', '!=', 'api_key'), eb('status', '!=', 'revoked')]));
      }

      const row = await update.returningAll().executeTakeFirst();
      if (!row) {
        if (
          status === 'active' &&
          (await db.selectFrom('credentials').select('id').where('id', '=', id).executeTakeFirst())
        ) {
          throw credentialErrors.apiKeyRevoked();
        }

        return null;
      }

      await saveCredentialAccess(db, id, change, ownerId);

      return (await hydrate(db, [row], ownerId))[0]!;
    });
  }

  /** Adds a missing owner MCP without replacing existing limits. */
  async admit(id: string, { mcpId, toolIds }: Admission): Promise<CredentialMetadata | null> {
    return this.admissionTransaction(async (db) => {
      // A concurrent PATCH may commit new limits while admission waits for the credential lock.
      const current = await lockCredential(db, id);
      if (!current || current.status === 'revoked') {
        return null;
      }

      const granted = await credentialMcpGrants(db, id, mcpId).executeTakeFirst();
      if (granted && current.status === 'active') {
        return null;
      }

      const row = await db
        .updateTable('credentials')
        .set({ status: 'active', updated_at: new Date().toISOString() })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();

      if (!granted) {
        await addAccess(db, 'credential', id, [{ mcpId, toolIds, includeFutureTools: false }]);
      }

      return toMetadata(row);
    });
  }

  /** Only a still-listed user can activate a new app inside the registration transaction, without a copy of its grants. */
  async admitListed(id: string, listedId: string, email: string): Promise<CredentialMetadata | null> {
    const row = await this.db
      .updateTable('credentials')
      .set({
        status: 'active',
        user_email: email,
        updated_at: new Date().toISOString(),
      })
      .where('id', '=', id)
      .where('status', '=', 'pending')
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('users')
            .select('id')
            .where('id', '=', listedId)
            .whereRef('login_user_id', '=', 'credentials.user_id'),
        ),
      )
      .returningAll()
      .executeTakeFirst();

    return row ? toMetadata(row) : null;
  }

  /** Reads saved names without depending on Relay availability or copying grants. */
  groupConsentTools(groupId: string): Promise<ConsentTool[]> {
    return this.db
      .selectFrom('mcp_tool_group_tools as selected')
      .innerJoin('tools as tool', 'tool.id', 'selected.tool_id')
      .innerJoin('mcps as mcp', 'mcp.id', 'tool.mcp_id')
      .leftJoin('mcp_tool_group_prefixes as override', (join) =>
        join
          .onRef('override.mcp_id', '=', 'mcp.id')
          .onRef('override.mcp_tool_group_id', '=', 'selected.mcp_tool_group_id'),
      )
      .where('selected.mcp_tool_group_id', '=', groupId)
      .select(['tool.id', 'tool.name', 'mcp.exposed', 'mcp.name as mcp', 'override.prefix'])
      .execute();
  }

  /** Commits registration, activation and one membership together, without replacing existing limits. */
  async admitGroup(
    input: NewClient,
    knownId: string | null,
    link: GroupAdmission,
  ): Promise<CredentialMetadata | 'unchanged' | 'blocked' | 'noTools'> {
    return this.db.transaction().execute(async (db) => {
      const credentials = new CredentialRepository(db);
      const current = knownId ? await lockCredential(db, knownId) : null;
      if (knownId && (!current || current.status === 'revoked' || current.user_id !== input.userId)) {
        return 'blocked';
      }

      const result = await checkGroupAdmission(db, link);
      if (result !== 'ready') {
        return result;
      }

      const client = current ? toMetadata(current) : await credentials.createPendingClient(input);
      if (current && current.client_id !== input.clientId) {
        await credentials.addRegistration(client.id, input.userId, input.clientId);
        const winner = await credentials.findClient(input.userId, input.clientId);
        if (winner?.id !== client.id) {
          return 'blocked';
        }
      }

      const added = await db
        .insertInto('credential_mcp_tool_groups')
        .values({ credential_id: client.id, mcp_tool_group_id: link.groupId })
        .onConflict((conflict) => conflict.doNothing())
        .returning('credential_id')
        .executeTakeFirst();
      if (!added && client.status === 'active') {
        return 'unchanged';
      }

      const row = await db
        .updateTable('credentials')
        .set({ status: 'active', updated_at: new Date().toISOString() })
        .where('id', '=', client.id)
        .returningAll()
        .executeTakeFirstOrThrow();

      return toMetadata(row);
    });
  }

  /** Retains ungranted members for attribution and intersects each tool with the current identity in one statement. */
  async groupCallAccess(
    id: string,
    groupId: string,
    hostname: string,
    isOwner: boolean = false,
  ): Promise<GroupCallAccess | null> {
    const selected = this.db
      .selectFrom('mcp_tool_group_tools')
      .select('tool_id')
      .where('mcp_tool_group_id', '=', groupId);
    const rows = await accessIdentity(this.db, id, isOwner)
      // A disabled link can already have conflicting prefixes by the time the credential is resolved.
      .leftJoin('mcp_tool_groups as link', (join) =>
        join.on('link.id', '=', groupId).on('link.link_enabled', '=', 1).on('link.link_hostname', '=', hostname),
      )
      .leftJoin('mcp_tool_group_mcps as member', 'member.mcp_tool_group_id', 'link.id')
      .leftJoin('mcps as mcp', 'mcp.id', 'member.mcp_id')
      .leftJoin('mcp_tool_group_prefixes as override', (join) =>
        join
          .onRef('override.mcp_id', '=', 'member.mcp_id')
          .onRef('override.mcp_tool_group_id', '=', 'member.mcp_tool_group_id'),
      )
      .leftJoin('tools as tool', (join) =>
        join
          .onRef('tool.mcp_id', '=', 'mcp.id')
          .on('tool.id', 'in', selected)
          .on((eb) => effectiveToolAccess(eb, this.db, id)),
      )
      .select([
        'link.id as linkId',
        'mcp.id as mcpId',
        'mcp.name as mcp',
        'mcp.relay_id as relayId',
        'mcp.exposed',
        'mcp.log_inputs as logInputs',
        'override.prefix',
        'tool.name as tool',
      ])
      .execute();

    const first = rows[0];
    if (!first) {
      return null;
    }

    const members = new Map<string, GroupMemberAccess>();
    for (const row of rows) {
      addGroupTool(members, row);
    }

    const { status, lastUsedAt, disconnectedAt, linkId, listedId, listedEmail, requiresLink } = first;

    return { status, lastUsedAt, disconnectedAt, members, linkId, listedId, listedEmail, requiresLink };
  }

  /** Reads status and effective tool names for one MCP in one statement (BE-62). */
  async callAccess(id: string, mcpId: string, isOwner: boolean): Promise<CredentialCallAccess | null> {
    const db = this.db;

    const rows = await accessIdentity(db, id, isOwner)
      .leftJoin('tools as tool', (join) =>
        join.on('tool.mcp_id', '=', mcpId).on((eb) => effectiveToolAccess(eb, db, id)),
      )
      .select('tool.name')
      .select((eb) =>
        eb
          .and([eb('listed.id', 'is', null), eb.exists(credentialMcpGrants(db, id, mcpId))])
          .as('hasCredentialMcpGrant'),
      )
      .execute();

    const first = rows[0];
    if (!first) {
      return null;
    }

    return {
      ...first,
      allowedToolNames: rows.flatMap(({ name }) => (name === null ? [] : [name])),
    };
  }

  /** The write guard also covers concurrent requests that read the same old timestamp. */
  async markUsed(id: string, time: string, cutoff: string, issuedAt: string | null = null): Promise<void> {
    await this.db
      .updateTable('credentials')
      .set({ last_used_at: time })
      .where('id', '=', id)
      .where('status', '!=', 'revoked')
      .where((eb) =>
        eb.or([
          eb('disconnected_at', 'is', null),
          ...(issuedAt === null ? [] : [eb('disconnected_at', '<', issuedAt)]),
        ]),
      )
      .where((eb) =>
        eb.or([
          eb('last_used_at', 'is', null),
          eb('last_used_at', '<=', cutoff),
          eb('last_used_at', '<=', eb.ref('disconnected_at')),
        ]),
      )
      .execute();
  }

  /** Deletes a credential with its grants, group memberships, and remembered registrations, returning whether it existed. */
  async delete(id: string): Promise<boolean> {
    return (
      (await this.db.deleteFrom('credentials').where('id', '=', id).returning('id').executeTakeFirst()) !== undefined
    );
  }

  /** Reads the first credential matching all supplied fields without resolving its access. */
  private findWhere(
    where: Partial<Pick<CredentialTable, 'id' | 'key_hash' | 'user_id' | 'client_id'>>,
  ): Promise<Selectable<CredentialTable> | undefined> {
    return this.db
      .selectFrom('credentials')
      .selectAll()
      .where((eb) => eb.and(where))
      .executeTakeFirst();
  }
}

/** Serializes consent with link changes and refuses groups without any saved tool. */
async function checkGroupAdmission(
  db: Kysely<Database>,
  link: GroupAdmission,
): Promise<'ready' | 'blocked' | 'noTools'> {
  const enabled = await db
    .updateTable('mcp_tool_groups')
    .set((eb) => ({ link_enabled: eb.ref('link_enabled') }))
    .where('id', '=', link.groupId)
    .where('link_enabled', '=', 1)
    .where('link_hostname', '=', link.hostname)
    .returning('id')
    .executeTakeFirst();
  if (!enabled) {
    return 'blocked';
  }

  const tool = await db
    .selectFrom('mcp_tool_group_tools')
    .select('tool_id')
    .where('mcp_tool_group_id', '=', link.groupId)
    .limit(1)
    .executeTakeFirst();

  return tool ? 'ready' : 'noTools';
}

type IdentityTables = Database & { credential: CredentialTable; listed: Nullable<Database['users']> };

/** Resolves the current account and relinking requirement identically for both address types. */
function accessIdentity(
  db: Kysely<Database>,
  id: string,
  isOwner: boolean,
): SelectQueryBuilder<IdentityTables, 'credential' | 'listed', AccessIdentity> {
  return db
    .selectFrom('credentials as credential')
    .leftJoin('users as listed', (join) =>
      join
        .onRef('listed.login_user_id', '=', 'credential.user_id')
        .on('credential.type', '=', 'oauth_grant')
        // An owner app never joins to a listed identity, even after the owner changes (BE-62).
        .on(sql.lit(!isOwner)),
    )
    .where('credential.id', '=', id)
    .select([
      'credential.status',
      'credential.disconnected_at as disconnectedAt',
      'credential.last_used_at as lastUsedAt',
      'listed.id as listedId',
      'listed.email as listedEmail',
    ])
    .select((eb) =>
      eb
        .and([
          sql.lit(!isOwner),
          eb('credential.type', '=', 'oauth_grant'),
          eb('listed.id', 'is', null),
          eb.exists(savedEmailMatch(db, eb.ref('credential.user_id'))),
        ])
        .as('requiresLink'),
    );
}

type ToolJoin = ExpressionBuilder<
  Database & {
    credential: CredentialTable;
    listed: Nullable<Database['users']>;
    tool: Database['tools'];
  },
  'credential' | 'listed' | 'tool'
>;

/** Chooses linked user grants exclusively, otherwise the credential's direct and inherited grants. */
function effectiveToolAccess(eb: ToolJoin, db: Kysely<Database>, id: string): Expression<SqlBool> {
  return eb.or([
    listedToolAccess(eb),
    eb.and([eb('listed.id', 'is', null), eb('tool.id', 'in', credentialToolIds(db, id))]),
  ]);
}

/** Listed clients use only grants belonging to their linked account. */
function listedToolAccess(eb: ToolJoin): Expression<SqlBool> {
  const direct = eb
    .selectFrom('user_tools as direct')
    .select('direct.tool_id')
    .whereRef('direct.user_id', '=', 'listed.id')
    .whereRef('direct.tool_id', '=', 'tool.id');
  const inherited = eb
    .selectFrom('user_mcp_tool_groups as membership')
    .innerJoin('mcp_tool_group_tools as grant', 'grant.mcp_tool_group_id', 'membership.mcp_tool_group_id')
    .select('grant.tool_id')
    .whereRef('membership.user_id', '=', 'listed.id')
    .whereRef('grant.tool_id', '=', 'tool.id');

  return eb.and([eb('listed.id', 'is not', null), eb.or([eb.exists(direct), eb.exists(inherited)])]);
}

/** Keys and clients without a listed account use the union of their own direct and group grants. */
function credentialToolIds(
  db: Kysely<Database>,
  id: string,
): SelectQueryBuilder<Database, 'credential_tools', { tool_id: string }> {
  const direct = db.selectFrom('credential_tools').select('tool_id').where('credential_id', '=', id);
  const inherited = db
    .selectFrom('credential_mcp_tool_groups as membership')
    .innerJoin('mcp_tool_group_tools as grant', 'grant.mcp_tool_group_id', 'membership.mcp_tool_group_id')
    .select('grant.tool_id')
    .where('membership.credential_id', '=', id);

  return direct.unionAll(inherited);
}

interface GroupToolRow {
  mcpId: string | null;
  mcp: string | null;
  relayId: string | null;
  exposed: number | null;
  logInputs: number | null;
  prefix: string | null;
  tool: string | null;
}

/** Indexes members by their effective prefix without turning an empty grant into access. */
function addGroupTool(members: Map<string, GroupMemberAccess>, row: GroupToolRow): void {
  const { mcpId, mcp, relayId, exposed, logInputs, tool } = row;
  if (mcpId === null || mcp === null || relayId === null) {
    return;
  }

  const prefix = row.prefix ?? mcp;
  let member = members.get(prefix);
  if (!member) {
    member = { mcpId, mcp, relayId, exposed: exposed === 1, logInputs: logInputs === 1, tools: new Set() };
    members.set(prefix, member);
  }

  if (tool !== null) {
    member.tools.add(tool);
  }
}

/** Finds list entries that require a verified link before a legacy client can proceed. */
function savedEmailMatch(
  db: Kysely<Database>,
  userId: Expression<string | null>,
): SelectQueryBuilder<Database, 'users', Pick<Database['users'], 'id'>> {
  return db
    .selectFrom('users')
    .select('users.id')
    .where((eb) => eb.exists(clientsWithSavedEmail(db, eb.ref('users.email')).where('app.user_id', '=', userId)));
}

/** Selects direct and inherited MCP grants for both admission and authorization, even for empty tool lists. */
function credentialMcpGrants(
  db: Kysely<Database>,
  id: string,
  mcpId: string,
): SelectQueryBuilder<Database, 'credential_mcps', Pick<Database['credential_mcps'], 'mcp_id'>> {
  const inherited = db
    .selectFrom('credential_mcp_tool_groups as membership')
    .innerJoin('mcp_tool_group_mcps as grant', 'grant.mcp_tool_group_id', 'membership.mcp_tool_group_id')
    .select('grant.mcp_id')
    .where('membership.credential_id', '=', id)
    .where('grant.mcp_id', '=', mcpId);

  return db
    .selectFrom('credential_mcps')
    .select('mcp_id')
    .where('credential_id', '=', id)
    .where('mcp_id', '=', mcpId)
    .unionAll(inherited);
}

/** Rechecks the account link under the credential lock before replacing either source of access. */
async function saveCredentialAccess(
  db: Transaction<Database>,
  id: string,
  { access, mcpToolGroupIds, expectedMcpToolGroupIds }: CredentialChange,
  ownerId: string | null,
): Promise<void> {
  const changesAccess = access !== undefined || mcpToolGroupIds !== undefined;
  if (changesAccess && (await linkedCredentialUser(db, id, ownerId)) !== undefined) {
    throw credentialErrors.clientFollowsUser();
  }

  if (expectedMcpToolGroupIds !== undefined) {
    await checkExpectedGroups(db, 'credential', id, expectedMcpToolGroupIds);
  }

  if (access !== undefined) {
    await replaceAccess(db, 'credential', id, access);
  }

  if (mcpToolGroupIds !== undefined) {
    await replaceGroups(db, 'credential', id, mcpToolGroupIds);
  }
}

/** Finds the user this client currently follows without treating the Hub owner as a listed person. */
async function linkedCredentialUser(
  db: Kysely<Database>,
  id: string,
  ownerId: string | null,
): Promise<string | undefined> {
  const user = await db
    .selectFrom('credentials')
    .innerJoin('users', 'users.login_user_id', 'credentials.user_id')
    .select('users.id')
    .where('credentials.id', '=', id)
    .where('credentials.type', '=', 'oauth_grant')
    .$if(ownerId !== null, (query) => query.where('credentials.user_id', '!=', ownerId!))
    .executeTakeFirst();

  return user?.id;
}

/** Serializes admission and delegated changes without altering registration precedence. */
function lockCredential(db: Kysely<Database>, id: string): Promise<Selectable<CredentialTable> | undefined> {
  return db
    .updateTable('credentials')
    .set((eb) => ({ updated_at: eb.ref('updated_at') }))
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst();
}

/** Locks users before the credential, then checks the complete access when activating or remembering a client. */
async function checkCredentialChange(
  db: Transaction<Database>,
  id: string,
  change: CredentialChange,
  owner: OwnerIdentity | null,
  actor: Extract<ManagementActor, { unlimited: false }>,
): Promise<void> {
  const ownerId = owner?.ownerUserId ?? null;
  const linked = await linkedCredentialUser(db, id, ownerId);
  await lockGrantUsers(db, actor.listedUserId, ...(linked ? [linked] : []));

  const row = await lockCredential(db, id);
  if (!row) {
    return;
  }

  if (row.type === 'api_key') {
    await checkAccessWithGroups(db, actor, 'credential', id, change.access, change.mcpToolGroupIds);
    return;
  }

  if (isOwnerClient(row.user_id, row.user_email, owner)) {
    throw credentialErrors.ownerClient();
  }

  if (linked !== (await linkedCredentialUser(db, id, ownerId))) {
    // A new link needs a user lock; do not acquire it after the credential lock.
    throw accessGrantErrors.resourceChanged();
  }

  const activating = change.status === 'active' && row.status !== 'active';
  const remembering = change.rememberApp === true;
  const needsCompleteAccess = activating || remembering;
  if (linked) {
    if (change.access !== undefined || change.mcpToolGroupIds !== undefined) {
      throw credentialErrors.clientFollowsUser();
    }

    if (needsCompleteAccess && linked !== actor.listedUserId) {
      await lockGrantGroups(db, actor.listedUserId, [], linked);
      const current = (await readEffectiveUserAccess(db, [linked])).get(linked) ?? [];
      await checkAccessChange(db, actor, [], current);
    }

    return;
  }

  if (!needsCompleteAccess) {
    await checkAccessWithGroups(db, actor, 'credential', id, change.access, change.mcpToolGroupIds);
    return;
  }

  await checkCompleteClientAccess(db, actor, id, change);
}

/** Checks retained and replacement grants together when existing access becomes usable again. */
async function checkCompleteClientAccess(
  db: Transaction<Database>,
  actor: Extract<ManagementActor, { unlimited: false }>,
  id: string,
  change: CredentialChange,
): Promise<void> {
  const groupIds = change.mcpToolGroupIds ?? (await readGroups(db, 'credential', [id])).get(id) ?? [];
  await lockGrantGroups(db, actor.listedUserId, groupIds);

  const groups = await readAccess(db, 'group', groupIds);
  const direct = change.access ?? (await readAccess(db, 'credential', [id])).get(id) ?? [];
  await checkAccessChange(db, actor, [], direct, [...groups.values()].flat());
}

/** Inserts a credential with a generated ID and matching creation and update timestamps. */
async function insertCredential(db: Kysely<Database>, row: NewRow): Promise<Selectable<CredentialTable>> {
  const now = new Date().toISOString();
  return db
    .insertInto('credentials')
    .values({ id: `${CREDENTIAL_ID_PREFIX}${randomUUID()}`, ...row, created_at: now, updated_at: now })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** Batches the REST view of direct and inherited access. */
async function hydrate(
  db: Kysely<Database>,
  rows: Selectable<CredentialTable>[],
  ownerId: string | null = null,
): Promise<Credential[]> {
  const identities = [
    ...new Set(rows.flatMap(({ user_id }) => (user_id === null || user_id === ownerId ? [] : [user_id]))),
  ];
  const linked = identities.length
    ? await db.selectFrom('users').select(['id', 'login_user_id']).where('login_user_id', 'in', identities).execute()
    : [];
  const users = new Map(linked.map(({ id, login_user_id }) => [login_user_id, id]));

  const userIds = [...users.values()];
  const ownIds = rows.filter((row) => !users.has(row.user_id)).map(({ id }) => id);

  const direct = await readAccess(db, 'credential', ownIds);
  const userAccess = await readEffectiveUserAccess(db, userIds);
  const groups = await readGroups(db, 'credential', ownIds);

  return rows.map((row) => {
    const userId = users.get(row.user_id) ?? null;
    const ids = groups.get(row.id) ?? [];
    const access = userId === null ? (direct.get(row.id) ?? []) : (userAccess.get(userId) ?? []);

    return { ...toMetadata(row), access, listedUserId: userId, mcpToolGroupIds: ids };
  });
}

/** Maps public metadata without exposing key material. */
function toMetadata(row: Selectable<CredentialTable>): CredentialMetadata {
  const redirectUris: string[] = row.redirect_uris === null ? [] : JSON.parse(row.redirect_uris);

  return {
    id: row.id,
    type: row.type,
    name: row.name,
    status: row.status,
    keyHint: row.key_hint,
    expiresAt: row.expires_at,
    userId: row.user_id,
    userEmail: row.user_email,
    clientId: row.client_id,
    redirectUris,
    requestedMcpId: row.requested_mcp_id,
    rememberApp: canRemember(redirectUris),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
    disconnectedAt: row.disconnected_at,
  };
}
