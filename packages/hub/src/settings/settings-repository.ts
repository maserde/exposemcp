import type { Database } from '@exposemcp/hub/db/database.ts';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { HUB_SETTINGS_NAME, LOGIN_PROVIDER_SETTING } from './settings-constants.ts';

/** Settings of the Hub, one JSON value for each name. Secrets inside are already encrypted. */
export class SettingsRepository {
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /** Commits related settings together while reusing the normal repository operations. */
  transaction(run: (settings: SettingsRepository) => Promise<void>): Promise<void> {
    return this.db.transaction().execute((db) => run(new SettingsRepository(db)));
  }

  /** Serializes offline changes before rechecking the confirmed Hub and provider in this transaction. */
  async lockHubSettings(): Promise<void> {
    await this.db
      .updateTable('settings')
      .set((expression) => ({ value: expression.ref('value') }))
      .where('name', '=', HUB_SETTINGS_NAME)
      .execute();
  }

  /** Drops provider-bound data; grant foreign keys cascade to remembered clients and access assignments. */
  async clearProviderAccess(): Promise<void> {
    await this.db.updateTable('users').set({ login_user_id: null, name: null, picture_url: null }).execute();

    await this.db.deleteFrom('console_sessions').execute();
    await this.db.deleteFrom('oauth_logins').execute();
    await this.db.deleteFrom('oauth_records').execute();
    await this.db.deleteFrom('credentials').where('type', '=', 'oauth_grant').execute();

    await this.db.deleteFrom('external_resources').where('type', 'in', ['redirect_uri', 'oauth_resource']).execute();
  }

  /** Looks up both kinds of reservation independently of their exposure state. */
  async hostnameReserved(hostname: string): Promise<boolean> {
    const group = this.db.selectFrom('mcp_tool_groups').select('id').where('link_hostname', '=', hostname);
    const match = await this.db
      .selectFrom('mcps')
      .select('id')
      .where('hostname', '=', hostname)
      .unionAll(group)
      .executeTakeFirst();

    return match !== undefined;
  }

  /** Parses the stored JSON value, returning null when the setting does not exist. */
  async find(name: string): Promise<unknown> {
    const row = await this.db.selectFrom('settings').select('value').where('name', '=', name).executeTakeFirst();

    return row ? JSON.parse(row.value) : null;
  }

  /** Reads only the unencrypted identity, even when the old API key is unreadable. */
  async legacyAuthkitUrl(): Promise<string | null> {
    const saved = await this.find('workos');
    if (saved === null) {
      return null;
    }

    return z.object({ authkitUrl: z.string().min(1) }).parse(saved).authkitUrl;
  }

  /** Claims a setting once so concurrent setup checks the winning identity. */
  async insertMissing(name: string, value: object): Promise<void> {
    await this.db
      .insertInto('settings')
      .values({ name, value: JSON.stringify(value), updated_at: new Date().toISOString() })
      .onConflict((conflict) => conflict.column('name').doNothing())
      .execute();
  }

  /** Inserts or replaces a named JSON setting and refreshes its update timestamp. */
  async save(name: string, value: object): Promise<void> {
    const row = { value: JSON.stringify(value), updated_at: new Date().toISOString() };

    await this.db
      .insertInto('settings')
      .values({ name, ...row })
      .onConflict((conflict) => conflict.column('name').doUpdateSet(row))
      .execute();
  }

  /** Removes one setting and reports whether it existed. */
  async delete(name: string): Promise<boolean> {
    const { numDeletedRows } = await this.db.deleteFrom('settings').where('name', '=', name).executeTakeFirst();

    return numDeletedRows > 0n;
  }

  /** Preserves the identity that owns saved user IDs when the encryption key is replaced. */
  async deleteAll(): Promise<void> {
    await this.db.transaction().execute(async (transaction) => {
      const saved = new SettingsRepository(transaction);
      if (!(await saved.find(LOGIN_PROVIDER_SETTING))) {
        const identity = await saved.legacyAuthkitUrl();
        if (identity) {
          await saved.insertMissing(LOGIN_PROVIDER_SETTING, { name: 'workos', identity });
        }
      }

      await transaction.deleteFrom('settings').where('name', '!=', LOGIN_PROVIDER_SETTING).execute();
    });
  }

  /** Checks whether the settings table has any entries. */
  async isEmpty(): Promise<boolean> {
    return !(await this.db.selectFrom('settings').select('name').limit(1).executeTakeFirst());
  }
}
