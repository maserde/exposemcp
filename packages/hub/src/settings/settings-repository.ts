import type { Kysely } from 'kysely';
import type { Database } from '../db/database.ts';

/** Settings of the Hub, one JSON value for each name. Secrets inside are already encrypted. */
export class SettingsRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Commits related settings together while reusing the normal repository operations. */
  transaction(run: (settings: SettingsRepository) => Promise<void>): Promise<void> {
    return this.#db.transaction().execute((db) => run(new SettingsRepository(db)));
  }

  async find(name: string): Promise<unknown> {
    const row = await this.#db.selectFrom('settings').select('value').where('name', '=', name).executeTakeFirst();
    return row ? JSON.parse(row.value) : null;
  }

  async save(name: string, value: object): Promise<void> {
    const row = { value: JSON.stringify(value), updated_at: new Date().toISOString() };
    await this.#db
      .insertInto('settings')
      .values({ name, ...row })
      .onConflict((conflict) => conflict.column('name').doUpdateSet(row))
      .execute();
  }

  async delete(name: string): Promise<boolean> {
    const { numDeletedRows } = await this.#db.deleteFrom('settings').where('name', '=', name).executeTakeFirst();
    return numDeletedRows > 0n;
  }

  async deleteAll(): Promise<void> {
    await this.#db.deleteFrom('settings').execute();
  }

  async isEmpty(): Promise<boolean> {
    return !(await this.#db.selectFrom('settings').select('name').limit(1).executeTakeFirst());
  }
}
