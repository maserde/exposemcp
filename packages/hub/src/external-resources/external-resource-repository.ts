import type { Kysely } from 'kysely';
import type { Database } from '../db/database.ts';
import type { ExternalResourceType } from './external-resource.ts';

export interface SavedResource {
  type: ExternalResourceType;
  name: string;
  /** Null while the Hub does not know yet if the resource was created. */
  externalId: string | null;
}

/** What the Hub created at Cloudflare and WorkOS. The Hub never deletes anything that is not in here (BE-18). */
export class ExternalResourceRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<SavedResource[]> {
    const rows = await this.#db.selectFrom('external_resources').selectAll().orderBy('created_at').execute();
    return rows.map(({ type, name, external_id }) => ({ type, name, externalId: external_id }));
  }

  async save({ type, name, externalId }: SavedResource): Promise<void> {
    await this.#db
      .insertInto('external_resources')
      .values({ type, name, external_id: externalId, created_at: new Date().toISOString() })
      .onConflict((conflict) => conflict.columns(['type', 'name']).doUpdateSet({ external_id: externalId }))
      .execute();
  }

  async delete({ type, name }: Pick<SavedResource, 'type' | 'name'>): Promise<void> {
    await this.#db.deleteFrom('external_resources').where('type', '=', type).where('name', '=', name).execute();
  }
}
