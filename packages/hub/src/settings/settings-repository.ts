import type { Database } from '@exposemcp/hub/db/database.ts';
import type { Kysely } from 'kysely';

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

  /** Parses the stored JSON value, returning null when the setting does not exist. */
  async find(name: string): Promise<unknown> {
    const row = await this.db.selectFrom('settings').select('value').where('name', '=', name).executeTakeFirst();
    return row ? JSON.parse(row.value) : null;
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

  /** Removes every saved setting without dropping the settings table. */
  async deleteAll(): Promise<void> {
    await this.db.deleteFrom('settings').execute();
  }

  /** Checks whether the settings table has any entries. */
  async isEmpty(): Promise<boolean> {
    return !(await this.db.selectFrom('settings').select('name').limit(1).executeTakeFirst());
  }
}
