import type { McpSummary } from '@mcp-platform/shared';
import type { Logger } from 'pino';
import type { PublicAddresses } from '../external-resources/public-addresses.ts';
import { HttpProblem } from '../http/problem.ts';
import type { RelayConnections } from '../relays/relay-connections.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import type { Mcp, McpChange, McpRepository, Tool } from './mcp-repository.ts';

export interface McpServiceOptions {
  mcps: McpRepository;
  connections: RelayConnections;
  hubSettings: HubSettingsStore;
  addresses: PublicAddresses;
  logger: Logger;
}

/** The MCPs that the Relays offer, and what the owner decided about them. */
export class McpService {
  readonly #options: McpServiceOptions;
  /** Reports are saved one after another, so an older one never overwrites a newer one. */
  #saving: Promise<void> = Promise.resolve();

  constructor(options: McpServiceOptions) {
    this.#options = options;
  }

  async list() {
    return (await this.#options.mcps.list()).map((mcp) => this.#toResponse(mcp));
  }

  async get(id: string) {
    return this.#toResponse(await this.#find(id));
  }

  /** Exposing an MCP gives it a hostname. Without one from the owner, it is `mcp-<name>` next to the Hub (BE-39). */
  async update(id: string, change: McpChange) {
    const mcp = await this.#find(id);
    const hostname =
      change.hostname ?? mcp.hostname ?? (change.exposed ? await this.#defaultHostname(mcp.name) : undefined);
    if (hostname && hostname !== mcp.hostname) {
      await this.#checkHostname(hostname);
    }
    const updated = await this.#options.mcps.update(id, {
      ...change,
      ...(change.hostname !== null && hostname !== undefined && { hostname }),
    });
    if (!updated) {
      throw notFound(id);
    }
    const { name, relayId, exposed, logInputs } = updated;
    this.#options.logger.info(
      { event: 'mcp_changed', relayId, mcp: name, exposed, hostname: updated.hostname, logInputs },
      'Changed an MCP',
    );
    if (change.exposed !== undefined || change.hostname !== undefined) {
      await this.#options.addresses.updateOrFail(updated.hostname);
    }
    return this.#toResponse(updated);
  }

  async delete(id: string): Promise<void> {
    const mcp = await this.#find(id);
    if (this.#summary(mcp)) {
      throw new HttpProblem(
        409,
        'mcp_in_use',
        'The Relay still offers this MCP. Remove it from mcp.json first, or hide it.',
      );
    }
    await this.#options.mcps.delete(id);
    this.#options.logger.info({ event: 'mcp_deleted', relayId: mcp.relayId, mcp: mcp.name }, 'Deleted an MCP');
    await this.#options.addresses.updateOrFail(null);
  }

  async listTools(mcpId: string) {
    await this.#find(mcpId);
    return (await this.#options.mcps.listTools(mcpId)).map(toToolResponse);
  }

  async listAllTools(review?: Tool['review']) {
    const tools = (await this.#options.mcps.listTools()).map(toToolResponse);
    return review ? tools.filter((tool) => tool.review === review) : tools;
  }

  async markToolReviewed(id: string) {
    const tool = await this.#options.mcps.markToolReviewed(id);
    if (!tool) {
      throw new HttpProblem(404, 'tool_not_found', `There is no tool with the ID "${id}".`);
    }
    return toToolResponse(tool);
  }

  /** Saves the MCPs and tools of a Relay. An offline MCP reports no tools, and its known tools stay. */
  saveReported(relayId: string, summaries: McpSummary[]): void {
    this.#saving = this.#saving.then(async () => {
      for (const { name, tools } of summaries) {
        await this.#saveOne(relayId, name, tools);
      }
    });
  }

  /** Waits until all reports are saved. */
  async close(): Promise<void> {
    await this.#saving;
  }

  async #saveOne(relayId: string, name: string, tools: McpSummary['tools']): Promise<void> {
    const { mcps, logger } = this.#options;
    try {
      const toReview = await mcps.saveReported(relayId, name, tools);
      if (toReview.length > 0) {
        logger.warn(
          {
            event: 'tools_need_review',
            relayId,
            mcp: name,
            tools: toReview.map((tool) => ({ name: tool.name, review: tool.review })),
          },
          'An MCP has new or changed tools',
        );
      }
    } catch (error) {
      logger.error({ event: 'mcp_not_saved', relayId, mcp: name, error }, 'Could not save the tools of an MCP');
    }
  }

  async #defaultHostname(name: string): Promise<string> {
    const settings = await this.#options.hubSettings.find();
    if (!settings) {
      throw new HttpProblem(
        409,
        'setup_needed',
        'The Hub has no public address yet. Run "hub setup" first, or give a hostname.',
      );
    }
    const { hostname } = new URL(settings.publicUrl);
    return `mcp-${name}.${hostname.split('.').slice(1).join('.')}`;
  }

  async #checkHostname(hostname: string): Promise<void> {
    const { mcps, hubSettings } = this.#options;
    const settings = await hubSettings.find();
    const taken =
      (await mcps.findByHostname(hostname)) || (settings && new URL(settings.publicUrl).hostname === hostname);
    if (taken) {
      throw new HttpProblem(409, 'hostname_taken', `The hostname "${hostname}" is already in use. Choose another one.`);
    }
  }

  async #find(id: string): Promise<Mcp> {
    const mcp = await this.#options.mcps.findById(id);
    if (!mcp) {
      throw notFound(id);
    }
    return mcp;
  }

  #summary({ relayId, name }: Mcp): McpSummary | undefined {
    return this.#options.connections.mcps(relayId).find((summary) => summary.name === name);
  }

  #toResponse(mcp: Mcp) {
    const summary = this.#summary(mcp);
    return {
      ...mcp,
      url: mcp.hostname && `https://${mcp.hostname}/mcp`,
      status: summary?.status ?? ('offline' as const),
      protocolVersion: summary?.protocolVersion ?? null,
    };
  }
}

function toToolResponse({ definition, ...tool }: Tool) {
  return { ...tool, description: definition.description ?? null };
}

function notFound(id: string): HttpProblem {
  return new HttpProblem(404, 'mcp_not_found', `There is no MCP with the ID "${id}".`);
}
