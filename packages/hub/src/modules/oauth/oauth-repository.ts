import { hash } from 'node:crypto';
import type { Database } from '@exposemcp/hub/db/database.ts';
import type { LoginIdentity, ProviderLogin, RenewedLogin } from '@exposemcp/hub/integrations/login-provider.ts';
import type { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import { SECOND_MS } from '@exposemcp/shared';
import type { Kysely, Transaction } from 'kysely';
import type { Adapter, AdapterPayload } from 'oidc-provider';
import { z } from 'zod';
import {
  CLIENT_SNAPSHOT_MODEL,
  EXPIRED_RECORD_BATCH_SIZE,
  MAX_UNUSED_REGISTRATIONS,
  OAUTH_KEYS_SETTING,
  PENDING_LOGIN_MODEL,
  REFRESH_TOKEN_REUSE_WINDOW_MS,
  UNUSED_REGISTRATION_LIFETIME_SECONDS,
} from './oauth-constants.ts';
import { oauthErrors } from './oauth-errors.ts';

type RecordRow = Database['oauth_records'];

type LoginRow = Database['oauth_logins'];

interface ConfirmedLogin extends ProviderLogin {
  confirmedAt: string | null;
}

export interface GrantIdentity {
  grantId: string;
  confirmedAt: string | null;
  checkedAt: string | null;
  profile: LoginIdentity;
}

interface SavedGrant extends GrantIdentity {
  clientPayload: string | null;
}

/** Produces a non-reversible lookup key for a library identifier. */
export function digest(id: string): string {
  return hash('sha256', id, 'hex');
}

/** Returns the current UTC timestamp for both database dialects. */
function now(): string {
  return new Date().toISOString();
}

/** Stores encrypted provider objects and grant ownership for one Hub. */
export class OAuthRepository {
  private readonly db: Kysely<Database>;
  private readonly encryption: Encryption;

  /** Binds storage to the current Hub's encryption key. */
  constructor(db: Kysely<Database>, encryption: Encryption) {
    this.db = db;
    this.encryption = encryption;
  }

  /** Lets concurrent initializers agree on the first key pair committed. */
  async initializeKeys(ciphertext: string): Promise<void> {
    await this.db
      .insertInto('settings')
      .values({ name: OAUTH_KEYS_SETTING, value: JSON.stringify({ ciphertext }), updated_at: now() })
      .onConflict((c) => c.column('name').doNothing())
      .execute();
  }

  /** Exposes only the model operations used by oidc-provider. */
  adapter(model: string): Adapter {
    return {
      /** Saves an encrypted library record. */
      upsert: (id: string, data: AdapterPayload, ttl?: number): Promise<void> => this.save(model, id, data, ttl),

      /** Finds the live record by its hashed key. */
      find: (id: string): Promise<AdapterPayload | undefined> => this.read(model, 'id_hash', digest(id)),

      /** Looks up a live record by its library UID. */
      findByUid: (uid: string): Promise<AdapterPayload | undefined> => this.read(model, 'uid', uid),

      /** Device flow is disabled. */
      findByUserCode: async (): Promise<undefined> => undefined,

      /** Allows duplicate refreshes but never duplicate code redemption. */
      consume: async (id: string): Promise<void> => {
        if (!(await this.claim(model, id))) {
          if (model === 'RefreshToken') {
            const saved = await this.read(model, 'id_hash', digest(id));
            if (saved && !saved.consumed) {
              return;
            }

            if (saved?.grantId) {
              await this.revoke(saved.grantId);
            }
          }

          throw oauthErrors.tokenAlreadyUsed();
        }
      },

      /** Deletes related records together for grants. */
      destroy: async (id: string): Promise<void> => {
        if (model === 'Grant') {
          return this.revoke(id);
        }

        await this.db
          .deleteFrom('oauth_records')
          .where('model', '=', model)
          .where('id_hash', '=', digest(id))
          .execute();
      },

      /** Revokes the entire grant. */
      revokeByGrantId: (id: string): Promise<void> => this.revoke(id),
    };
  }

  /** Seals the full object, preserving the first consumption timestamp on updates. */
  private async save(model: string, id: string, data: AdapterPayload, ttl?: number): Promise<void> {
    // Each authorization must authenticate independently. Interactions and grants still persist.
    if (model === 'Session') {
      return;
    }

    const seconds = model === 'Client' ? UNUSED_REGISTRATION_LIFETIME_SECONDS : ttl;
    const row: RecordRow = {
      model,
      id_hash: digest(id),
      grant_id: model === 'Grant' ? id : (data.grantId ?? null),
      uid: data.uid ?? null,
      payload: await this.encryption.encrypt(JSON.stringify(data)),
      consumed_at: null,
      expires_at: seconds === undefined ? null : new Date(Date.now() + seconds * SECOND_MS).toISOString(),
      created_at: now(),
    };

    if (model === 'Client') {
      return this.register(row);
    }

    const insert = this.db.insertInto('oauth_records').values(row);
    if (model === PENDING_LOGIN_MODEL) {
      await insert.onConflict((c) => c.columns(['model', 'id_hash']).doNothing()).execute();
      return;
    }

    await insert
      .onConflict((c) =>
        c
          .columns(['model', 'id_hash'])
          .doUpdateSet({ payload: row.payload, expires_at: row.expires_at, uid: row.uid, grant_id: row.grant_id }),
      )
      .execute();
  }

  /** Serializes quota decisions on the shared settings row before counting unclaimed clients. */
  private async register(row: RecordRow): Promise<void> {
    await this.db.transaction().execute(async (db) => {
      await db
        .updateTable('settings')
        .set((eb) => ({ updated_at: eb.ref('updated_at') }))
        .where('name', '=', OAUTH_KEYS_SETTING)
        .execute();

      const { count } = await db
        .selectFrom('oauth_records')
        .select((eb) => eb.fn.countAll().as('count'))
        .where('model', '=', 'Client')
        .where('expires_at', '>', now())
        .executeTakeFirstOrThrow();
      if (Number(count) >= MAX_UNUSED_REGISTRATIONS) {
        throw oauthErrors.registrationQuotaReached();
      }

      await db.insertInto('oauth_records').values(row).execute();
    });
  }

  /** Hides consumption only during the fixed refresh retry window. */
  private async read(model: string, column: 'uid' | 'id_hash', value: string): Promise<AdapterPayload | undefined> {
    // Ignore sessions written before isolation, including lookups by UID.
    if (model === 'Session') {
      return undefined;
    }

    const row = await this.db
      .selectFrom('oauth_records')
      .select(['payload', 'consumed_at'])
      .where('model', '=', model)
      .where(column, '=', value)
      .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', now())]))
      .executeTakeFirst();
    if (!row || (model === PENDING_LOGIN_MODEL && row.consumed_at)) {
      return undefined;
    }

    const data: AdapterPayload = z.looseObject({}).parse(JSON.parse(await this.encryption.decrypt(row.payload)));
    if (row.consumed_at) {
      const time = Date.parse(row.consumed_at);
      if (model !== 'RefreshToken' || Date.now() - time >= REFRESH_TOKEN_REUSE_WINDOW_MS) {
        data.consumed = Math.floor(time / SECOND_MS);
      }
    }

    return data;
  }

  /** Claims a live record exactly once across concurrent requests. */
  async claim(model: string, id: string): Promise<boolean> {
    const result = await this.db
      .updateTable('oauth_records')
      .set({ consumed_at: now() })
      .where('model', '=', model)
      .where('id_hash', '=', digest(id))
      .where('consumed_at', 'is', null)
      .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', now())]))
      .executeTakeFirst();

    return result.numUpdatedRows === 1n;
  }

  /** Saves a provider login and promotes its registration in one transaction. */
  async addLogin(
    grantId: string,
    clientId: string,
    { identity, refreshToken, confirmedAt }: ConfirmedLogin,
  ): Promise<void> {
    const encrypted = refreshToken ? await this.encryption.encrypt(refreshToken) : null;

    await this.db.transaction().execute(async (db) => {
      if (!URL.canParse(clientId)) {
        const promoted = await db
          .updateTable('oauth_records')
          .set({ expires_at: null })
          .where('model', '=', 'Client')
          .where('id_hash', '=', digest(clientId))
          .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', now())]))
          .executeTakeFirst();
        if (!promoted.numUpdatedRows) {
          throw oauthErrors.registrationExpired();
        }
      }

      await db
        .insertInto('oauth_logins')
        .values({
          grant_id: grantId,
          client_id: clientId,
          user_id: identity.userId,
          email: identity.email,
          email_verified: Number(identity.emailVerified),
          name: identity.name,
          picture_url: identity.pictureUrl,
          refresh_token: encrypted,
          identity_confirmed_at: confirmedAt,
          checked_at: null,
          created_at: now(),
        })
        .execute();
    });
  }

  /** Loads renewal state without returning the clear token to identity consumers. */
  async login(grantId: string): Promise<LoginRow | undefined> {
    return this.db.selectFrom('oauth_logins').selectAll().where('grant_id', '=', grantId).executeTakeFirst();
  }

  /** Persists the rotated secret only if the grant has not been disconnected. */
  async checked(grantId: string, renewal: RenewedLogin, confirmedAt: string): Promise<boolean> {
    const { identity, refreshToken } = renewal;
    const profile = identity && {
      email: identity.email,
      email_verified: Number(identity.emailVerified),
      name: identity.name,
      picture_url: identity.pictureUrl,
    };

    const result = await this.db
      .updateTable('oauth_logins')
      .set({
        ...profile,
        refresh_token: await this.encryption.encrypt(refreshToken),
        // An unavailable identity endpoint must remain retryable even after token rotation.
        checked_at: renewal.identityFailure ? null : confirmedAt,
        identity_confirmed_at: identity ? confirmedAt : null,
      })
      .where('grant_id', '=', grantId)
      .executeTakeFirst();

    return result.numUpdatedRows === 1n;
  }

  /** Reads the issuing grant and its client together, distinguishing a missing client from a dead grant. */
  async findSavedGrant(userId: string, clientId: string, grantHash: string): Promise<SavedGrant | null> {
    const isMetadataClient = URL.canParse(clientId);
    const model = isMetadataClient ? CLIENT_SNAPSHOT_MODEL : 'Client';
    const clientHash = digest(isMetadataClient ? grantHash : clientId);
    const timestamp = now();

    const row = await this.db
      .selectFrom('oauth_logins as l')
      .innerJoin('oauth_records as r', 'r.grant_id', 'l.grant_id')
      .leftJoin('oauth_records as client', (join) => {
        const registration = join
          .on('client.model', '=', model)
          .on('client.id_hash', '=', clientHash)
          .on((eb) => eb.or([eb('client.expires_at', 'is', null), eb('client.expires_at', '>', timestamp)]));
        return isMetadataClient ? registration.onRef('client.grant_id', '=', 'l.grant_id') : registration;
      })
      .where('r.model', '=', 'Grant')
      .where('r.id_hash', '=', grantHash)
      .where('r.expires_at', '>', timestamp)
      .where('l.user_id', '=', userId)
      .where('l.client_id', '=', clientId)
      .select([
        'l.grant_id',
        'l.identity_confirmed_at',
        'l.checked_at',
        'l.email',
        'l.email_verified',
        'l.name',
        'l.picture_url',
        'client.payload',
      ])
      .executeTakeFirst();
    if (!row) {
      return null;
    }

    return {
      grantId: row.grant_id,
      confirmedAt: row.identity_confirmed_at,
      checkedAt: row.checked_at,
      clientPayload: row.payload === null ? null : await this.encryption.decrypt(row.payload),
      profile: {
        userId,
        email: row.email,
        emailVerified: Boolean(row.email_verified),
        name: row.name,
        pictureUrl: row.picture_url,
        authenticatedAtMs: null,
      },
    };
  }

  /** Removes a grant and all associated records together. */
  async revoke(id: string): Promise<void> {
    await this.db.transaction().execute(async (db) => {
      await db.deleteFrom('oauth_records').where('grant_id', '=', id).execute();
      await db.deleteFrom('oauth_logins').where('grant_id', '=', id).execute();
    });
  }

  /** Ends selected clients for one user without touching other users. */
  async endLogins(userId: string, clientIds: readonly string[], transaction: Transaction<Database>): Promise<void> {
    if (!clientIds.length) {
      return;
    }

    const grants = transaction
      .selectFrom('oauth_logins')
      .select('grant_id')
      .where('user_id', '=', userId)
      .where('client_id', 'in', clientIds);

    await transaction.deleteFrom('oauth_records').where('grant_id', 'in', grants).execute();
    await transaction
      .deleteFrom('oauth_logins')
      .where('user_id', '=', userId)
      .where('client_id', 'in', clientIds)
      .execute();
  }

  /** Sweeps one bounded, indexed batch, including logins belonging to expired grants. */
  async cleanup(): Promise<void> {
    await this.db.transaction().execute(async (db) => {
      const at = now();
      const rows = await db
        .selectFrom('oauth_records')
        .select(['model', 'id_hash', 'grant_id'])
        .where('expires_at', '<=', at)
        .orderBy('expires_at')
        .limit(EXPIRED_RECORD_BATCH_SIZE)
        .execute();
      if (!rows.length) {
        return;
      }

      const grants = rows.flatMap((row) => (row.model === 'Grant' && row.grant_id ? [row.grant_id] : []));
      if (grants.length) {
        await db.deleteFrom('oauth_logins').where('grant_id', 'in', grants).execute();
        await db.deleteFrom('oauth_records').where('grant_id', 'in', grants).execute();
      }

      await db
        .deleteFrom('oauth_records')
        .where('expires_at', '<=', at)
        .where((eb) =>
          eb(
            eb.refTuple('model', 'id_hash'),
            'in',
            rows.map((row) => eb.tuple(row.model, row.id_hash)),
          ),
        )
        .execute();
    });
  }
}
