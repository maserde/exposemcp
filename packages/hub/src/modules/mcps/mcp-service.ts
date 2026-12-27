import type { McpAccess } from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';
import { mcpResourceUrl } from '@exposemcp/hub/modules/external-resources/mcp-address.ts';
import type { PublicAddresses } from '@exposemcp/hub/modules/external-resources/public-addresses.ts';
import type { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import type { McpSummary } from '@exposemcp/shared';
import type { Logger } from 'pino';
import type { Mcp, McpChange, McpRepository, Tool } from './mcp-repository.ts';
import { mcpLogEvents } from './mcps-constants.ts';
import { mcpErrors } from './mcps-errors.ts';

export interface ReportedMcp extends Mcp {
  url: string | null;
  status: McpSummary['status'];
  protocolVersion: McpSummary['protocolVersion'];
}

export interface OwnMcp extends Pick<ReportedMcp, 'id' | 'name' | 'url' | 'status'> {
  tools: Pick<Tool, 'id' | 'name'>[];
}

export interface CatalogTool extends Omit<Tool, 'definition'> {
  description: string | null;
}

export interface McpServiceOptions {
  mcps: McpRepository;
  connections: RelayConnections;
  hubSettings: HubSettingsStore;
  addresses: PublicAddresses;
  logger: Logger;
}

/** The MCPs that the Relays offer, and what the owner decided about them. */
export class McpService {
  private readonly options: McpServiceOptions;
  /** Reports are saved one after another, so an older one never overwrites a newer one. */
  private saving: Promise<void> = Promise.resolve();

  constructor(options: McpServiceOptions) {
    this.options = options;
  }

  /** Returns stored MCPs with current Relay status and protocol information. */
  async list(): Promise<ReportedMcp[]> {
    return (await this.options.mcps.list()).map((mcp) => this.toResponse(mcp));
  }

  /** Projects exposed MCPs and tool labels from the caller's effective grants. */
  async listAccessible(access: McpAccess[]): Promise<OwnMcp[]> {
    const ids = new Set(
      access
        .filter(({ toolIds, includeFutureTools }) => toolIds.length || includeFutureTools)
        .map(({ mcpId }) => mcpId),
    );
    if (!ids.size) {
      return [];
    }
    const mcps = (await this.list()).filter(({ id, exposed }) => exposed && ids.has(id));
    const visible = new Set(mcps.map(({ id }) => id));
    const tools = await this.options.mcps.listToolLabels(
      access.filter(({ mcpId }) => visible.has(mcpId)).flatMap(({ toolIds }) => toolIds),
    );
    const byMcp = Map.groupBy(tools, ({ mcpId }) => mcpId);
    return mcps.map(({ id, name, url, status }) => ({
      id,
      name,
      url,
      status,
      tools: (byMcp.get(id) ?? []).map(({ id, name }) => ({ id, name })),
    }));
  }

  /** Returns the MCP with current Relay status or throws if the ID is unknown. */
  async get(id: string): Promise<ReportedMcp> {
    return this.toResponse(await this.find(id));
  }

  /** Saves MCP changes before reconciling public addresses when exposure or hostname is supplied (BE-39). */
  async update(id: string, change: McpChange, onSaved?: () => void): Promise<ReportedMcp> {
    const mcp = await this.find(id);
    const hostname =
      change.hostname ?? mcp.hostname ?? (change.exposed ? await this.defaultHostname(mcp.name) : undefined);
    if (hostname && hostname !== mcp.hostname) {
      await this.checkHostname(hostname);
    }
    const updated = await this.options.mcps.update(id, {
      ...change,
      ...(change.hostname !== null && hostname !== undefined && { hostname }),
    });
    if (!updated) {
      throw mcpErrors.mcpNotFound(id);
    }
    onSaved?.();
    const { name, relayId, exposed, logInputs } = updated;
    this.options.logger.info(
      { event: mcpLogEvents.mcpChanged.event, relayId, mcp: name, exposed, hostname: updated.hostname, logInputs },
      mcpLogEvents.mcpChanged.message,
    );
    if (change.exposed !== undefined || change.hostname !== undefined) {
      await this.options.addresses.updateOrFail(updated.hostname);
    }
    return this.toResponse(updated);
  }

  /** Deletes an MCP only when its Relay is not reporting it, removing tools and grants before reconciling addresses. */
  async delete(id: string, onSaved?: () => void): Promise<void> {
    const mcp = await this.find(id);
    if (this.summary(mcp)) {
      throw mcpErrors.mcpInUse();
    }
    if (await this.options.mcps.delete(id)) {
      onSaved?.();
    }
    this.options.logger.info(
      { event: mcpLogEvents.mcpDeleted.event, relayId: mcp.relayId, mcp: mcp.name },
      mcpLogEvents.mcpDeleted.message,
    );
    await this.options.addresses.updateOrFail(null);
  }

  /** Returns catalog tools for an existing MCP and throws if the MCP is unknown. */
  async listTools(mcpId: string): Promise<CatalogTool[]> {
    await this.find(mcpId);
    return (await this.options.mcps.listTools(mcpId)).map(toToolResponse);
  }

  /** Returns catalog tools across MCPs, optionally filtered by review status. */
  async listAllTools(review?: Tool['review']): Promise<CatalogTool[]> {
    const tools = (await this.options.mcps.listTools()).map(toToolResponse);
    return review ? tools.filter((tool) => tool.review === review) : tools;
  }

  /** Marks the current tool definition as reviewed and throws if the tool is missing. */
  async markToolReviewed(id: string): Promise<CatalogTool> {
    const tool = await this.options.mcps.markToolReviewed(id);
    if (!tool) {
      throw mcpErrors.toolNotFound(id);
    }
    return toToolResponse(tool);
  }

  /** Saves the MCPs and tools of a Relay. An offline MCP reports no tools, and its known tools stay. */
  saveReported(relayId: string, summaries: McpSummary[]): void {
    this.saving = this.saving.then(async () => {
      for (const { name, tools } of summaries) {
        await this.saveOne(relayId, name, tools);
      }
    });
  }

  /** Waits for outstanding Relay report writes to settle, with write failures logged separately. */
  async close(): Promise<void> {
    await this.saving;
  }

  /** Saves a reported MCP catalog and logs any review needs or write failure. */
  private async saveOne(relayId: string, name: string, tools: McpSummary['tools']): Promise<void> {
    const { mcps, logger } = this.options;
    try {
      const toReview = await mcps.saveReported(relayId, name, tools);
      if (toReview.length > 0) {
        logger.warn(
          {
            event: mcpLogEvents.toolsNeedReview.event,
            relayId,
            mcp: name,
            tools: toReview.map((tool) => ({ name: tool.name, review: tool.review })),
          },
          mcpLogEvents.toolsNeedReview.message,
        );
      }
    } catch (error) {
      logger.error(
        { event: mcpLogEvents.mcpNotSaved.event, relayId, mcp: name, error },
        mcpLogEvents.mcpNotSaved.message,
      );
    }
  }

  /** Derives the default MCP hostname from the Hub's public hostname and requires saved Hub settings. */
  private async defaultHostname(name: string): Promise<string> {
    const settings = await this.options.hubSettings.find();
    if (!settings) {
      throw setupNeededErrors.publicAddressOrHostnameRequired();
    }
    const { hostname } = new URL(settings.publicUrl);
    return `mcp-${name}.${hostname.split('.').slice(1).join('.')}`;
  }

  /** Rejects hostnames already assigned to an MCP or used by the Hub itself. */
  private async checkHostname(hostname: string): Promise<void> {
    const { mcps, hubSettings } = this.options;
    const settings = await hubSettings.find();
    const taken =
      (await mcps.findByHostname(hostname)) || (settings && new URL(settings.publicUrl).hostname === hostname);
    if (taken) {
      throw mcpErrors.hostnameTaken(hostname);
    }
  }

  /** Returns the stored MCP or throws the service's not-found error. */
  private async find(id: string): Promise<Mcp> {
    const mcp = await this.options.mcps.findById(id);
    if (!mcp) {
      throw mcpErrors.mcpNotFound(id);
    }
    return mcp;
  }

  /** Returns the Relay's current report for this MCP, or undefined if it is not reported. */
  private summary({ relayId, name }: Mcp): McpSummary | undefined {
    return this.options.connections.mcps(relayId).find((summary) => summary.name === name);
  }

  /** Adds the MCP URL and current Relay report, defaulting to offline when no report is available. */
  private toResponse(mcp: Mcp): ReportedMcp {
    const summary = this.summary(mcp);
    return {
      ...mcp,
      url: mcp.hostname && mcpResourceUrl(mcp.hostname),
      status: summary?.status ?? ('offline' as const),
      protocolVersion: summary?.protocolVersion ?? null,
    };
  }
}

/** Returns catalog fields with a nullable description, without exposing the full tool definition. */
function toToolResponse({ definition, ...tool }: Tool): CatalogTool {
  return { ...tool, description: definition.description ?? null };
}
