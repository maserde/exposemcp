import type { Kysely } from 'kysely';
import type { Database } from '../../db/database.ts';
import type { ExternalResourceType } from './external-resource.ts';

export interface SavedResource {
  type: ExternalResourceType;
  name: string;
  /** Null while the Hub does not know yet if the resource was created. */
  externalId: string | null;
}

export type ResourceKey = Pick<SavedResource, 'type' | 'name'>;

/** What the Hub created at Cloudflare and WorkOS. The Hub never deletes anything that is not in here (BE-18). */
export class ExternalResourceRepository {
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /** Returns the Hub's external resource inventory in creation order. */
  async list(): Promise<SavedResource[]> {
    const rows = await this.db.selectFrom('external_resources').selectAll().orderBy('created_at').execute();
    return rows.map(({ type, name, external_id }) => ({ type, name, externalId: external_id }));
  }

  /** Finds the saved resource for one type and name. */
  async find({ type, name }: ResourceKey): Promise<SavedResource | undefined> {
    const row = await this.db
      .selectFrom('external_resources')
      .select('external_id')
      .where('type', '=', type)
      .where('name', '=', name)
      .executeTakeFirst();
    return row && { type, name, externalId: row.external_id };
  }

  /** Records ownership by resource type and name, preserving the original creation time on updates. */
  async save({ type, name, externalId }: SavedResource): Promise<void> {
    await this.db
      .insertInto('external_resources')
      .values({ type, name, external_id: externalId, created_at: new Date().toISOString() })
      .onConflict((conflict) => conflict.columns(['type', 'name']).doUpdateSet({ external_id: externalId }))
      .execute();
  }

  /** Removes the ownership record without changing the external resource itself. */
  async delete({ type, name }: ResourceKey): Promise<void> {
    await this.db.deleteFrom('external_resources').where('type', '=', type).where('name', '=', name).execute();
  }
}
