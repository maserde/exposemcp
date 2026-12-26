import type { McpSummary } from '@exposemcp/shared';
import type { Logger } from 'pino';
import type { PublicAddresses } from '../external-resources/public-addresses.ts';
import { mcpResourceUrl } from '../mcp-endpoint/mcp-address.ts';
import type { RelayConnections } from '../relays/relay-connections.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import { setupErrors } from '../setup/setup-errors.ts';
import { accessLogEvents } from './access-constants.ts';
import { mcpAccessErrors } from './access-errors.ts';
import type { Mcp, McpChange, McpRepository, Tool } from './mcp-repository.ts';

export interface ReportedMcp extends Mcp {
  url: string | null;
  status: McpSummary['status'];
  protocolVersion: McpSummary['protocolVersion'];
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

  async list(): Promise<ReportedMcp[]> {
    return (await this.options.mcps.list()).map((mcp) => this.toResponse(mcp));
  }

  async get(id: string): Promise<ReportedMcp> {
    return this.toResponse(await this.find(id));
  }

  /** Exposing an MCP gives it a hostname. Without one from the owner, it is `mcp-<name>` next to the Hub (BE-39). */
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
      throw mcpAccessErrors.mcpNotFound(id);
    }
    onSaved?.();
    const { name, relayId, exposed, logInputs } = updated;
    this.options.logger.info(
      { event: accessLogEvents.mcpChanged.event, relayId, mcp: name, exposed, hostname: updated.hostname, logInputs },
      accessLogEvents.mcpChanged.message,
    );
    if (change.exposed !== undefined || change.hostname !== undefined) {
      await this.options.addresses.updateOrFail(updated.hostname);
    }
    return this.toResponse(updated);
  }

  async delete(id: string, onSaved?: () => void): Promise<void> {
    const mcp = await this.find(id);
    if (this.summary(mcp)) {
      throw mcpAccessErrors.mcpInUse();
    }
    if (await this.options.mcps.delete(id)) {
      onSaved?.();
    }
    this.options.logger.info(
      { event: accessLogEvents.mcpDeleted.event, relayId: mcp.relayId, mcp: mcp.name },
      accessLogEvents.mcpDeleted.message,
    );
    await this.options.addresses.updateOrFail(null);
  }

  async listTools(mcpId: string): Promise<CatalogTool[]> {
    await this.find(mcpId);
    return (await this.options.mcps.listTools(mcpId)).map(toToolResponse);
  }

  async listAllTools(review?: Tool['review']): Promise<CatalogTool[]> {
    const tools = (await this.options.mcps.listTools()).map(toToolResponse);
    return review ? tools.filter((tool) => tool.review === review) : tools;
  }

  async markToolReviewed(id: string): Promise<CatalogTool> {
    const tool = await this.options.mcps.markToolReviewed(id);
    if (!tool) {
      throw mcpAccessErrors.toolNotFound(id);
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

  /** Waits until all reports are saved. */
  async close(): Promise<void> {
    await this.saving;
  }

  private async saveOne(relayId: string, name: string, tools: McpSummary['tools']): Promise<void> {
    const { mcps, logger } = this.options;
    try {
      const toReview = await mcps.saveReported(relayId, name, tools);
      if (toReview.length > 0) {
        logger.warn(
          {
            event: accessLogEvents.toolsNeedReview.event,
            relayId,
            mcp: name,
            tools: toReview.map((tool) => ({ name: tool.name, review: tool.review })),
          },
          accessLogEvents.toolsNeedReview.message,
        );
      }
    } catch (error) {
      logger.error(
        { event: accessLogEvents.mcpNotSaved.event, relayId, mcp: name, error },
        accessLogEvents.mcpNotSaved.message,
      );
    }
  }

  private async defaultHostname(name: string): Promise<string> {
    const settings = await this.options.hubSettings.find();
    if (!settings) {
      throw setupErrors.publicAddressOrHostnameRequired();
    }
    const { hostname } = new URL(settings.publicUrl);
    return `mcp-${name}.${hostname.split('.').slice(1).join('.')}`;
  }

  private async checkHostname(hostname: string): Promise<void> {
    const { mcps, hubSettings } = this.options;
    const settings = await hubSettings.find();
    const taken =
      (await mcps.findByHostname(hostname)) || (settings && new URL(settings.publicUrl).hostname === hostname);
    if (taken) {
      throw mcpAccessErrors.hostnameTaken(hostname);
    }
  }

  private async find(id: string): Promise<Mcp> {
    const mcp = await this.options.mcps.findById(id);
    if (!mcp) {
      throw mcpAccessErrors.mcpNotFound(id);
    }
    return mcp;
  }

  private summary({ relayId, name }: Mcp): McpSummary | undefined {
    return this.options.connections.mcps(relayId).find((summary) => summary.name === name);
  }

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

function toToolResponse({ definition, ...tool }: Tool): CatalogTool {
  return { ...tool, description: definition.description ?? null };
}
