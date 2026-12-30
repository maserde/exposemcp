import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Database, McpTable, ToolTable } from '@exposemcp/hub/db/database.ts';
import { grantFutureTool } from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';
import type { Tool as ToolDefinition } from '@exposemcp/shared';
import type { Kysely, Selectable } from 'kysely';
import { MCP_ID_PREFIX } from './mcps-constants.ts';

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

export interface GroupLink {
  id: string;
  name: string;
  hostname: string;
  label: string | null;
}

export type EndpointTarget = Mcp | GroupLink;

interface TargetFields {
  mcp: string | null;
  mcpToolGroupId?: string;
  mcpToolGroup?: string;
}

/** Names the public resource without treating a group as one of its members. */
export function targetFields(target: EndpointTarget): TargetFields {
  if ('label' in target) {
    return { mcp: null, mcpToolGroupId: target.id, mcpToolGroup: target.name };
  }

  return { mcp: target.name };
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

/** Maps a stored MCP row to its public field names and boolean flags. */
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

/** Returns a tool with its parsed definition and review status relative to the reviewed version. */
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
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /** Reads names for explicitly granted tools without loading definitions. */
  async listToolLabels(ids: string[]): Promise<Pick<Tool, 'id' | 'mcpId' | 'name'>[]> {
    if (!ids.length) {
      return [];
    }
    return this.db
      .selectFrom('tools')
      .select(['id', 'mcp_id as mcpId', 'name'])
      .where('id', 'in', ids)
      .orderBy('name')
      .orderBy('id')
      .execute();
  }

  /** Returns all saved MCPs sorted by name and then ID. */
  async list(): Promise<Mcp[]> {
    return (await this.db.selectFrom('mcps').selectAll().orderBy('name').orderBy('id').execute()).map(toMcp);
  }

  /** Returns the saved MCP with this ID, or null if it is unknown. */
  async findById(id: string): Promise<Mcp | null> {
    const row = await this.db.selectFrom('mcps').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toMcp(row) : null;
  }

  /** Returns the saved MCP that uses this name on the given Relay. */
  async findByRelayAndName(relayId: string, name: string): Promise<Mcp | null> {
    const row = await this.db
      .selectFrom('mcps')
      .selectAll()
      .where('relay_id', '=', relayId)
      .where('name', '=', name)
      .executeTakeFirst();
    return row ? toMcp(row) : null;
  }

  /** Resolves the same exposed resource for discovery, OAuth and tool requests. */
  async findTarget(hostname: string): Promise<EndpointTarget | null> {
    const mcp = await this.findByHostname(hostname);
    if (mcp?.exposed && mcp.hostname === hostname) {
      return mcp;
    }

    const group = await this.findGroupLink(hostname);

    return group ? { ...group, hostname } : null;
  }

  /** Resolves only enabled group links for the public MCP endpoint. */
  async findGroupLink(hostname: string): Promise<{ id: string; name: string; label: string | null } | undefined> {
    return this.db
      .selectFrom('mcp_tool_groups')
      .select(['id', 'name', 'label'])
      .where('link_hostname', '=', hostname)
      .where('link_enabled', '=', 1)
      .executeTakeFirst();
  }

  /** Returns the saved MCP for a hostname, even if it is hidden. */
  async findByHostname(hostname: string): Promise<Mcp | null> {
    const row = await this.db.selectFrom('mcps').selectAll().where('hostname', '=', hostname).executeTakeFirst();
    return row ? toMcp(row) : null;
  }

  /** Saves only the supplied MCP settings, returning null when the MCP is missing. */
  async update(id: string, { hostname, exposed, logInputs }: McpChange): Promise<Mcp | null> {
    const row = await this.db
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

  /** Deletes the MCP, its tools and associated grants, returning whether the MCP existed. */
  async delete(id: string): Promise<boolean> {
    return (await this.db.deleteFrom('mcps').where('id', '=', id).returning('id').executeTakeFirst()) !== undefined;
  }

  /** Returns tools sorted by name and ID, optionally scoped to one MCP. */
  async listTools(mcpId?: string): Promise<Tool[]> {
    const query = this.db.selectFrom('tools').selectAll().orderBy('name').orderBy('id');
    return (await (mcpId === undefined ? query : query.where('mcp_id', '=', mcpId)).execute()).map(toTool);
  }

  /** Returns the stored tool and its review state, or null if the ID is absent. */
  async findTool(id: string): Promise<Tool | null> {
    const row = await this.db.selectFrom('tools').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toTool(row) : null;
  }

  /** Marks the current definition as reviewed, or returns null if the tool is missing. */
  async markToolReviewed(id: string): Promise<Tool | null> {
    const row = await this.db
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
    return this.db.transaction().execute(async (db) => {
      const now = new Date().toISOString();
      const times = { created_at: now, updated_at: now };
      await db
        .insertInto('mcps')
        .values({
          id: `${MCP_ID_PREFIX}${randomUUID()}`,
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
          await grantFutureTool(db, mcpId, tool.id);
        }
        if (tool.review !== 'reviewed') {
          changed.push(tool);
        }
      }
      return changed;
    });
  }
}
