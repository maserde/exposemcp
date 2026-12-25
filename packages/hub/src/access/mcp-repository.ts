import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Tool as ToolDefinition } from '@mcp-platform/shared';
import type { Kysely, Selectable } from 'kysely';
import type { Database, McpTable, ToolTable } from '../db/database.ts';

export interface Mcp {
  id: string;
  relayId: string;
  name: string;
  hostname: string | null;
  exposed: boolean;
  logInputs: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Tool {
  id: string;
  mcpId: string;
  name: string;
  /** `new` and `changed` tools wait for a look by the owner (BE-21). */
  review: 'new' | 'changed' | 'reviewed';
  definition: ToolDefinition;
  createdAt: string;
  updatedAt: string;
}

export interface McpChange {
  hostname?: string | null | undefined;
  exposed?: boolean | undefined;
  logInputs?: boolean | undefined;
}

function toMcp(row: Selectable<McpTable>): Mcp {
  return {
    id: row.id,
    relayId: row.relay_id,
    name: row.name,
    hostname: row.hostname,
    exposed: row.exposed === 1,
    logInputs: row.log_inputs === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTool(row: Selectable<ToolTable>): Tool {
  const review =
    row.reviewed_definition === null ? 'new' : row.reviewed_definition === row.definition ? 'reviewed' : 'changed';
  return {
    id: row.id,
    mcpId: row.mcp_id,
    name: row.name,
    review,
    definition: JSON.parse(row.definition),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class McpRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<Mcp[]> {
    return (await this.#db.selectFrom('mcps').selectAll().orderBy('name').orderBy('id').execute()).map(toMcp);
  }

  async findById(id: string): Promise<Mcp | null> {
    const row = await this.#db.selectFrom('mcps').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toMcp(row) : null;
  }

  async findByHostname(hostname: string): Promise<Mcp | null> {
    const row = await this.#db.selectFrom('mcps').selectAll().where('hostname', '=', hostname).executeTakeFirst();
    return row ? toMcp(row) : null;
  }

  async update(id: string, { hostname, exposed, logInputs }: McpChange): Promise<Mcp | null> {
    const row = await this.#db
      .updateTable('mcps')
      .set({
        ...(hostname !== undefined && { hostname }),
        ...(exposed !== undefined && { exposed: Number(exposed) }),
        ...(logInputs !== undefined && { log_inputs: Number(logInputs) }),
        updated_at: new Date().toISOString(),
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? toMcp(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    return (await this.#db.deleteFrom('mcps').where('id', '=', id).returning('id').executeTakeFirst()) !== undefined;
  }

  async listTools(mcpId?: string): Promise<Tool[]> {
    const query = this.#db.selectFrom('tools').selectAll().orderBy('name').orderBy('id');
    return (await (mcpId === undefined ? query : query.where('mcp_id', '=', mcpId)).execute()).map(toTool);
  }

  async findTool(id: string): Promise<Tool | null> {
    const row = await this.#db.selectFrom('tools').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toTool(row) : null;
  }

  async markToolReviewed(id: string): Promise<Tool | null> {
    const row = await this.#db
      .updateTable('tools')
      .set((expression) => ({
        reviewed_definition: expression.ref('definition'),
        updated_at: new Date().toISOString(),
      }))
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? toTool(row) : null;
  }

  /**
   * Saves what a Relay reported about one MCP, and returns the tools that need a look by the owner.
   * The first tools of a new MCP count as reviewed, because the owner has not given access to it yet.
   */
  async saveReported(relayId: string, name: string, definitions: ToolDefinition[]): Promise<Tool[]> {
    return this.#db.transaction().execute(async (db) => {
      const now = new Date().toISOString();
      const times = { created_at: now, updated_at: now };
      await db
        .insertInto('mcps')
        .values({
          id: `mcp_${randomUUID()}`,
          relay_id: relayId,
          name,
          hostname: null,
          exposed: 0,
          log_inputs: 0,
          ...times,
        })
        .onConflict((conflict) => conflict.columns(['relay_id', 'name']).doNothing())
        .execute();
      const { id: mcpId } = await db
        .selectFrom('mcps')
        .select('id')
        .where('relay_id', '=', relayId)
        .where('name', '=', name)
        .executeTakeFirstOrThrow();
      const known = new Map(
        (await db.selectFrom('tools').selectAll().where('mcp_id', '=', mcpId).execute()).map((row) => [row.name, row]),
      );
      const changed: Tool[] = [];
      for (const definition of definitions) {
        const saved = known.get(definition.name);
        if (saved && isDeepStrictEqual(JSON.parse(saved.definition), definition)) {
          continue;
        }
        // A definition that changed back to the reviewed one keeps its exact text, so it counts as reviewed again.
        const reviewed = saved?.reviewed_definition;
        const text =
          reviewed && isDeepStrictEqual(JSON.parse(reviewed), definition) ? reviewed : JSON.stringify(definition);
        const row = saved
          ? await db
              .updateTable('tools')
              .set({ definition: text, updated_at: now })
              .where('id', '=', saved.id)
              .returningAll()
              .executeTakeFirstOrThrow()
          : await db
              .insertInto('tools')
              .values({
                id: `tol_${randomUUID()}`,
                mcp_id: mcpId,
                name: definition.name,
                definition: text,
                reviewed_definition: known.size === 0 ? text : null,
                ...times,
              })
              .returningAll()
              .executeTakeFirstOrThrow();
        const tool = toTool(row);
        if (!saved) {
          // From here on it is a normal tool, so a tool that the owner removed stays blocked (BE-21).
          await db
            .insertInto('credential_tools')
            .columns(['credential_id', 'tool_id'])
            .expression(
              db
                .selectFrom('credential_mcps')
                .select((expression) => ['credential_id', expression.val(tool.id).as('tool_id')])
                .where('mcp_id', '=', mcpId)
                .where('include_future_tools', '=', 1),
            )
            .execute();
        }
        if (tool.review !== 'reviewed') {
          changed.push(tool);
        }
      }
      return changed;
    });
  }
}
