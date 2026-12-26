import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { CredentialTable, Database } from '../db/database.ts';
import { isAllowed } from './user-repository.ts';

export type CredentialType = CredentialTable['type'];
export type CredentialStatus = CredentialTable['status'];

/** Which tools of one MCP a credential can use. */
export interface McpAccess {
  mcpId: string;
  includeFutureTools: boolean;
  toolIds: string[];
}

export interface Credential {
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
  access: McpAccess[];
  createdAt: string;
  updatedAt: string;
}

export interface NewApiKey {
  name: string;
  keyHash: string;
  keyHint: string;
  expiresAt: string;
  access: McpAccess[];
}

export interface NewClient {
  name: string;
  userId: string;
  userEmail: string | null;
  clientId: string;
  redirectUris: string[];
  requestedMcpId: string;
}

export interface CredentialChange {
  name?: string | undefined;
  status?: CredentialStatus | undefined;
  rememberApp?: boolean | undefined;
  access?: McpAccess[] | undefined;
}

export interface Admission {
  mcpId: string;
  toolIds: string[];
  rememberApp: boolean;
  /** The verified email of a user on the list (BE-60). Null for the owner. */
  allowedEmail: string | null;
}

type NewRow = Omit<CredentialTable, 'id' | 'remember_app' | 'created_at' | 'updated_at'>;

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

export class CredentialRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(type: CredentialType): Promise<Credential[]> {
    const rows = await this.#db
      .selectFrom('credentials')
      .selectAll()
      .where('type', '=', type)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return Promise.all(rows.map((row) => this.#toCredential(this.#db, row)));
  }

  findById(id: string): Promise<Credential | null> {
    return this.#findWhere({ id });
  }

  findByKeyHash(keyHash: string): Promise<Credential | null> {
    return this.#findWhere({ key_hash: keyHash });
  }

  async findClient(userId: string, clientId: string): Promise<Credential | null> {
    const client = await this.#findWhere({ user_id: userId, client_id: clientId });
    if (client) {
      return client;
    }
    const registration = await this.#db
      .selectFrom('credential_clients')
      .select('credential_id')
      .where('user_id', '=', userId)
      .where('client_id', '=', clientId)
      .executeTakeFirst();
    return registration ? this.findById(registration.credential_id) : null;
  }

  /** The apps of this user that keep their access when they register again. */
  async listRemembered(userId: string): Promise<Credential[]> {
    const rows = await this.#db
      .selectFrom('credentials')
      .selectAll()
      .where('user_id', '=', userId)
      .where('remember_app', '=', 1)
      .execute();
    return Promise.all(rows.map((row) => this.#toCredential(this.#db, row)));
  }

  async addRegistration(credentialId: string, userId: string, clientId: string): Promise<void> {
    await this.#db
      .insertInto('credential_clients')
      .values({ credential_id: credentialId, user_id: userId, client_id: clientId })
      .onConflict((conflict) => conflict.columns(['user_id', 'client_id']).doNothing())
      .execute();
  }

  async countPending(): Promise<number> {
    const { count } = await this.#db
      .selectFrom('credentials')
      .select((expression) => expression.fn.countAll().as('count'))
      .where('status', '=', 'pending')
      .executeTakeFirstOrThrow();
    return Number(count);
  }

  createApiKey({ name, keyHash, keyHint, expiresAt, access }: NewApiKey): Promise<Credential> {
    return this.#create(
      {
        ...emptyRow,
        type: 'api_key',
        status: 'active',
        name,
        key_hash: keyHash,
        key_hint: keyHint,
        expires_at: expiresAt,
      },
      access,
    );
  }

  /** A new app has no access until the owner approves it (BE-09). */
  createPendingClient({
    name,
    userId,
    userEmail,
    clientId,
    redirectUris,
    requestedMcpId,
  }: NewClient): Promise<Credential> {
    return this.#create(
      {
        ...emptyRow,
        type: 'oauth_grant',
        status: 'pending',
        name,
        user_id: userId,
        user_email: userEmail,
        client_id: clientId,
        redirect_uris: JSON.stringify(redirectUris),
        requested_mcp_id: requestedMcpId,
      },
      [],
    );
  }

  async update(id: string, { name, status, rememberApp, access }: CredentialChange): Promise<Credential | null> {
    return this.#db.transaction().execute(async (db) => {
      const row = await db
        .updateTable('credentials')
        .set({
          ...(name !== undefined && { name }),
          ...(status !== undefined && { status }),
          ...(rememberApp !== undefined && { remember_app: Number(rememberApp) }),
          updated_at: new Date().toISOString(),
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        return null;
      }
      if (access) {
        await this.#saveAccess(db, id, access);
      }
      return this.#toCredential(db, row);
    });
  }

  /** Adds one MCP and keeps all other access. Returns null when the app or the person was blocked or removed in the meantime. */
  async admit(id: string, { mcpId, toolIds, rememberApp, allowedEmail }: Admission): Promise<Credential | null> {
    return this.#db.transaction().execute(async (db) => {
      // Checked in the same transaction, so a person who is removed at this moment cannot get in.
      if (allowedEmail !== null && !(await isAllowed(db, allowedEmail, mcpId))) {
        return null;
      }
      const row = await db
        .updateTable('credentials')
        .set({
          status: 'active',
          updated_at: new Date().toISOString(),
          ...(rememberApp && { remember_app: 1 }),
          // The person may have changed their email. Removing them from the list finds their apps by this one.
          ...(allowedEmail !== null && { user_email: allowedEmail }),
        })
        .where('id', '=', id)
        .where('status', '!=', 'revoked')
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        return null;
      }
      // Several requests of the same app can arrive at the same time.
      await db
        .insertInto('credential_mcps')
        .values({ credential_id: id, mcp_id: mcpId, include_future_tools: 0 })
        .onConflict((conflict) => conflict.columns(['credential_id', 'mcp_id']).doNothing())
        .execute();
      for (const toolId of toolIds) {
        await db
          .insertInto('credential_tools')
          .values({ credential_id: id, tool_id: toolId })
          .onConflict((conflict) => conflict.columns(['credential_id', 'tool_id']).doNothing())
          .execute();
      }
      return this.#toCredential(db, row);
    });
  }

  async delete(id: string): Promise<boolean> {
    return (
      (await this.#db.deleteFrom('credentials').where('id', '=', id).returning('id').executeTakeFirst()) !== undefined
    );
  }

  #create(row: NewRow, access: McpAccess[]): Promise<Credential> {
    return this.#db.transaction().execute(async (db) => {
      const now = new Date().toISOString();
      const created = await db
        .insertInto('credentials')
        .values({ id: `crd_${randomUUID()}`, ...row, created_at: now, updated_at: now })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.#saveAccess(db, created.id, access);
      return this.#toCredential(db, created);
    });
  }

  async #saveAccess(db: Kysely<Database>, credentialId: string, access: McpAccess[]): Promise<void> {
    await db.deleteFrom('credential_mcps').where('credential_id', '=', credentialId).execute();
    await db.deleteFrom('credential_tools').where('credential_id', '=', credentialId).execute();
    for (const { mcpId, includeFutureTools, toolIds } of access) {
      await db
        .insertInto('credential_mcps')
        .values({ credential_id: credentialId, mcp_id: mcpId, include_future_tools: Number(includeFutureTools) })
        .execute();
      for (const toolId of toolIds) {
        await db.insertInto('credential_tools').values({ credential_id: credentialId, tool_id: toolId }).execute();
      }
    }
  }

  async #findWhere(
    where: Partial<Pick<CredentialTable, 'id' | 'key_hash' | 'user_id' | 'client_id'>>,
  ): Promise<Credential | null> {
    const row = await this.#db
      .selectFrom('credentials')
      .selectAll()
      .where((expression) => expression.and(where))
      .executeTakeFirst();
    return row ? this.#toCredential(this.#db, row) : null;
  }

  async #toCredential(db: Kysely<Database>, row: Selectable<CredentialTable>): Promise<Credential> {
    const mcps = await db
      .selectFrom('credential_mcps')
      .selectAll()
      .where('credential_id', '=', row.id)
      .orderBy('mcp_id')
      .execute();
    const tools = await db
      .selectFrom('credential_tools')
      .innerJoin('tools', 'tools.id', 'credential_tools.tool_id')
      .select(['tools.id', 'tools.mcp_id'])
      .where('credential_id', '=', row.id)
      .orderBy('tools.name')
      .execute();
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
      redirectUris: row.redirect_uris === null ? [] : JSON.parse(row.redirect_uris),
      requestedMcpId: row.requested_mcp_id,
      rememberApp: row.remember_app === 1,
      access: mcps.map(({ mcp_id: mcpId, include_future_tools }) => ({
        mcpId,
        includeFutureTools: include_future_tools === 1,
        toolIds: tools.filter((tool) => tool.mcp_id === mcpId).map(({ id }) => id),
      })),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
