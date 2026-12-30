import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Database, McpToolGroupTable } from '@exposemcp/hub/db/database.ts';
import { databaseErrorCodes } from '@exposemcp/hub/db/db-constants.ts';
import type { ManagementActor } from '@exposemcp/hub/http/management-actor.ts';
import type { McpAccess } from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';
import type { AccessInput } from '@exposemcp/hub/modules/access-grants/access-grants.ts';
import { accessGrantErrors } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';
import type { McpHostnames } from '@exposemcp/hub/settings/mcp-hostnames.ts';
import type { LogEvent } from '@exposemcp/shared';
import type { Kysely, Selectable } from 'kysely';
import type { Logger } from 'pino';
import { type McpToolGroup, McpToolGroupRepository } from './mcp-tool-group-repository.ts';
import type { GroupSettings } from './mcp-tool-group-schemas.ts';
import { mcpToolGroupLogEvents } from './mcp-tool-groups-constants.ts';
import { mcpToolGroupErrors } from './mcp-tool-groups-errors.ts';

interface CreateMcpToolGroupInput {
  name: string;
  access?: AccessInput[] | undefined;
}

interface GroupInput extends GroupSettings {
  name?: string | undefined;
  access?: AccessInput[] | undefined;
  expectedAccess?: McpAccess[] | undefined;
}

/** The part of the public addresses that a group link needs (BE-100). */
export interface GroupAddresses {
  updateOrFail(hostname?: string | null): Promise<void>;
}

/** Orders MCP and tool IDs for stable access comparisons without mutating the input. */
function orderedAccess(access: McpAccess[]): McpAccess[] {
  return access
    .map(({ mcpId, includeFutureTools, toolIds }) => ({ mcpId, includeFutureTools, toolIds: toolIds.toSorted() }))
    .sort((a, b) => (a.mcpId < b.mcpId ? -1 : Number(a.mcpId > b.mcpId)));
}

/** Rejects stale snapshots without treating a different grant order as an edit. */
function accessCheck(expected: McpAccess[] | undefined): ((saved: McpAccess[]) => void) | undefined {
  if (expected === undefined) {
    return undefined;
  }

  return (saved: McpAccess[]): void => {
    if (!isDeepStrictEqual(orderedAccess(saved), orderedAccess(expected))) {
      throw accessGrantErrors.resourceChanged();
    }
  };
}

/** Manages the named, reusable sets of grants in BE-62. */
export class McpToolGroupService {
  private readonly groups: McpToolGroupRepository;
  private readonly logger: Logger;
  private readonly hostnames: McpHostnames;
  private readonly addresses: GroupAddresses;

  /** Shares hostname reservations with the MCP service and uses the same public addresses. */
  constructor(db: Kysely<Database>, logger: Logger, hostnames: McpHostnames, addresses: GroupAddresses) {
    this.groups = new McpToolGroupRepository(db);
    this.logger = logger;
    this.hostnames = hostnames;
    this.addresses = addresses;
  }

  /** Returns MCP tool groups with their grants and membership counts. */
  async list(): Promise<McpToolGroup[]> {
    return this.groups.list();
  }

  /** Returns the MCP tool group and its grants or throws if it no longer exists. */
  async get(id: string): Promise<McpToolGroup> {
    const [group] = await this.groups.list(id);
    if (!group) {
      throw mcpToolGroupErrors.mcpToolGroupNotFound(id);
    }
    return group;
  }

  /** Creates a named MCP tool group with the supplied MCP and tool grants. */
  async create(
    { name, access }: CreateMcpToolGroupInput,
    requestId: string,
    actor: ManagementActor,
  ): Promise<McpToolGroup> {
    return this.save({ name, access }, mcpToolGroupLogEvents.mcpToolGroupCreated, requestId, actor);
  }

  /**
   * Updates the grants inherited by group members, rejecting changes when the supplied snapshot is stale.
   * Sending `link.enabled` also updates the public address after the save, so the same request can run again.
   */
  async update(
    id: string,
    input: GroupInput,
    requestId: string,
    actor: ManagementActor,
    onSaved?: () => void,
  ): Promise<McpToolGroup> {
    const save = (): Promise<McpToolGroup> =>
      this.save(input, mcpToolGroupLogEvents.mcpToolGroupChanged, requestId, actor, id);

    // A concurrent rename must not change the default slug between reading and saving it.
    const group = await (input.link || input.name !== undefined ? this.hostnames.run(save) : save());

    onSaved?.();

    const changesAddress = input.link?.enabled !== undefined && group.link.hostname !== null;
    if (changesAddress) {
      await this.addresses.updateOrFail(group.link.hostname);
    }

    return group;
  }

  /** Resolves a link under the hostname queue before opening the database transaction. */
  private async linkHostname(id: string, input: GroupInput): Promise<string | undefined> {
    if (!input.link) {
      return undefined;
    }

    const { slug, enabled } = input.link;
    if (slug === undefined && !enabled) {
      return undefined;
    }

    const saved = await this.groups.linkState(id);
    if (!saved) {
      throw mcpToolGroupErrors.mcpToolGroupNotFound(id);
    }

    const current = saved.link_hostname;
    const keepAddress = current !== null && (slug === undefined || this.hostnames.matchesSlug(current, slug));
    if (saved.link_enabled && !keepAddress) {
      throw mcpToolGroupErrors.linkEnabled();
    }

    const hubHostname = await this.hostnames.hubHostname();
    const hostname = keepAddress
      ? current
      : this.hostnames.defaultHostname(slug ?? input.name ?? saved.name, hubHostname);
    await this.hostnames.checkHostname(hostname, current, hubHostname);

    return hostname;
  }

  /** Removes the group and its assignments via cascading foreign keys, then removes the address of its link. */
  async delete(id: string, requestId: string, onSaved?: () => void): Promise<void> {
    const removed = await this.groups.delete(id);
    if (!removed) {
      throw mcpToolGroupErrors.mcpToolGroupNotFound(id);
    }

    onSaved?.();

    this.log(mcpToolGroupLogEvents.mcpToolGroupRemoved, removed, [], requestId);

    if (removed.link_hostname !== null) {
      await this.addresses.updateOrFail(null);
    }
  }

  /** Saves metadata and grants in the same transaction. */
  private async save(
    input: GroupInput,
    logEvent: LogEvent,
    requestId: string,
    actor: ManagementActor,
    existingId?: string,
  ): Promise<McpToolGroup> {
    const { name, access, expectedAccess, label, link, prefixes } = input;
    const id = existingId ?? `agr_${randomUUID()}`;
    const hostname = await this.linkHostname(id, input);
    const now = new Date().toISOString();

    const group = await this.groups
      .save({
        id,
        isNew: existingId === undefined,
        name,
        now,
        access,
        checkAccess: accessCheck(expectedAccess),
        actor,
        label,
        hostname,
        enabled: link?.enabled,
        prefixes,
      })
      .catch((error: unknown) => {
        const code = (error as { code?: string }).code;
        if (code === databaseErrorCodes.postgresUniqueViolation || code === databaseErrorCodes.sqliteUniqueViolation) {
          throw mcpToolGroupErrors.alreadyExists(name);
        }

        throw error;
      });

    if (!group) {
      throw mcpToolGroupErrors.mcpToolGroupNotFound(id);
    }

    this.log(
      logEvent,
      group,
      group.access.map(({ mcpId }) => mcpId),
      requestId,
    );

    return group;
  }

  /** Logs owner changes without credentials or tool payloads. */
  private log(
    logEvent: LogEvent,
    group: McpToolGroup | Selectable<McpToolGroupTable>,
    mcpIds: string[],
    requestId: string,
  ): void {
    const { id, name } = group;
    const details =
      logEvent === mcpToolGroupLogEvents.mcpToolGroupChanged && 'link' in group
        ? {
            linkEnabled: group.link.enabled,
            linkHostname: group.link.hostname,
            userCount: group.userCount,
            apiKeyCount: group.apiKeyCount,
            clientCount: group.clientCount,
          }
        : {};

    this.logger.warn(
      { event: logEvent.event, requestId, mcpToolGroupId: id, name, mcpIds, ...details },
      logEvent.message,
    );
  }
}
