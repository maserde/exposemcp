import { isDeepStrictEqual } from 'node:util';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import type { OwnerChangeDetails } from '@exposemcp/hub/http/rest-app.ts';
import type { McpAccess } from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';
import { mcpResourceUrl } from '@exposemcp/hub/modules/external-resources/mcp-address.ts';
import type { PublicAddresses } from '@exposemcp/hub/modules/external-resources/public-addresses.ts';
import type { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import type { RelayRepository } from '@exposemcp/hub/modules/relays/relay-repository.ts';
import { relayErrors } from '@exposemcp/hub/modules/relays/relays-errors.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import type { ManagedConfiguration, ManagedEntry, ManageOperation, McpSummary } from '@exposemcp/shared';
import type { Logger } from 'pino';
import type { Mcp, McpChange, McpRepository, Tool } from './mcp-repository.ts';
import type { CreateMcpInput, McpConfigurationResponse, ReplaceMcpConfigurationInput } from './mcp-schemas.ts';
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
  relays: RelayRepository;
  connections: RelayConnections;
  hubSettings: HubSettingsStore;
  addresses: PublicAddresses;
  logger: Logger;
}

interface ManagementContext {
  requestId: string;
  onSaved: (details: OwnerChangeDetails) => void;
}

/** The MCPs that the Relays offer, and what the owner decided about them. */
export class McpService {
  private readonly options: McpServiceOptions;
  /** Reports are saved one after another, so an older one never overwrites a newer one. */
  private saving: Promise<void> = Promise.resolve();
  private readonly configurationChanges = new Set<string>();
  private readonly exposing = new Map<string, number>();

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

  /** Adds a URL MCP on a Relay and makes sure the Hub has its private catalog record. */
  async add(input: CreateMcpInput, context: ManagementContext): Promise<ReportedMcp> {
    const { relayId, name, configuration, secrets } = input;
    const { mcps, relays } = this.options;
    if (!(await relays.findById(relayId))) {
      throw relayErrors.relayNotFound(relayId);
    }
    await this.saving;
    if (await mcps.findByRelayAndName(relayId, name)) {
      throw mcpErrors.mcpNameTaken();
    }
    this.requireCommandManagement(relayId, configuration);
    await this.sendManagement(relayId, { action: 'add', name, entry: configuration, secrets }, context);
    const save = this.saving.then(async () => {
      await mcps.saveReported(relayId, name, []);
      return await mcps.findByRelayAndName(relayId, name);
    });
    this.saving = save.then(
      () => undefined,
      () => undefined,
    );
    const record = await save;
    if (!record) {
      throw mcpErrors.mcpNameTaken();
    }
    return this.toResponse(record);
  }

  /** Reads the current configuration without saving it in the Hub. */
  async readConfiguration(id: string, requestId: string): Promise<McpConfigurationResponse> {
    const mcp = await this.find(id);
    return toConfigurationResponse(await this.currentConfiguration(mcp, requestId));
  }

  /** Replaces a configuration, hiding an exposed MCP first when its target could change. */
  async replaceConfiguration(
    id: string,
    input: ReplaceMcpConfigurationInput,
    context: ManagementContext,
  ): Promise<McpConfigurationResponse> {
    this.beginConfigurationChange(id);
    try {
      const mcp = await this.find(id);
      const { configuration, expectedRevision, secrets } = input;
      this.requireCommandManagement(mcp.relayId, configuration);
      const current = await this.currentConfiguration(mcp, context.requestId);
      if (current.revision !== expectedRevision) {
        throw mcpErrors.configurationChanged();
      }
      const changesTarget = current.hidden || changesExposedTarget(current.entry, configuration);
      if (mcp.exposed && changesTarget) {
        await this.hideForChange(mcp, context);
      }
      const replaced = await this.sendManagement(
        mcp.relayId,
        { action: 'replace', name: mcp.name, entry: configuration, expectedRevision, secrets },
        context,
      );
      if (!replaced) {
        throw relayErrors.managementUnknown();
      }
      return toConfigurationResponse(replaced);
    } finally {
      this.configurationChanges.delete(id);
    }
  }

  /** Hides an exposed MCP, then removes its Relay configuration but keeps its Hub record. */
  async removeConfiguration(id: string, expectedRevision: string, context: ManagementContext): Promise<void> {
    this.beginConfigurationChange(id);
    try {
      const mcp = await this.find(id);
      const current = await this.currentConfiguration(mcp, context.requestId);
      if (current.revision !== expectedRevision) {
        throw mcpErrors.configurationChanged();
      }
      await this.hideForChange(mcp, context);
      await this.sendManagement(mcp.relayId, { action: 'remove', name: mcp.name, expectedRevision }, context);
    } finally {
      this.configurationChanges.delete(id);
    }
  }

  /** Keeps an exposure change from overlapping a configuration change. */
  async update(id: string, change: McpChange, onSaved?: () => void): Promise<ReportedMcp> {
    if (change.exposed !== true) {
      return this.updateRecord(id, change, onSaved);
    }
    if (this.configurationChanges.has(id)) {
      throw mcpErrors.configurationChanged();
    }
    this.exposing.set(id, (this.exposing.get(id) ?? 0) + 1);
    try {
      return await this.updateRecord(id, change, onSaved);
    } finally {
      const remaining = (this.exposing.get(id) ?? 1) - 1;
      if (remaining) {
        this.exposing.set(id, remaining);
      } else {
        this.exposing.delete(id);
      }
    }
  }

  /** Saves MCP changes before reconciling public addresses when exposure or hostname is supplied (BE-39). */
  private async updateRecord(id: string, change: McpChange, onSaved?: () => void): Promise<ReportedMcp> {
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
      const level = this.options.connections.managementLevel(mcp.relayId);
      throw mcpErrors.mcpInUse(level === 'url' || level === 'all');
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

  /** Refuses a known URL-only connection before sending command settings. */
  private requireCommandManagement(relayId: string, entry: ManagedEntry): void {
    if ('command' in entry && this.options.connections.managementLevel(relayId) === 'url') {
      throw mcpErrors.managementNotAllowed();
    }
  }

  /** Reserves an MCP before any asynchronous exposure or configuration work. */
  private beginConfigurationChange(id: string): void {
    if (this.configurationChanges.has(id) || this.exposing.has(id)) {
      throw mcpErrors.configurationChanged();
    }
    this.configurationChanges.add(id);
  }

  /** Saves the hide through the same public-address path as an explicit owner hide. */
  private async hideForChange(mcp: Mcp, { onSaved }: ManagementContext): Promise<void> {
    if (mcp.exposed) {
      await this.updateRecord(mcp.id, { exposed: false }, () => onSaved({ relayId: mcp.relayId, mcp: mcp.name }));
    }
  }

  /** Reads the Relay's current configuration and rejects absent success payloads. */
  private async currentConfiguration(mcp: Mcp, requestId: string): Promise<ManagedConfiguration> {
    const state = await this.sendManagement(
      mcp.relayId,
      { action: 'read', name: mcp.name },
      { requestId, onSaved: () => undefined },
    );
    if (!state) {
      throw mcpErrors.relayChangeFailed();
    }
    return state;
  }

  /** Maps safe Relay results to owner errors and audits confirmed or uncertain changes. */
  private async sendManagement(
    relayId: string,
    operation: ManageOperation,
    { requestId, onSaved }: ManagementContext,
  ): Promise<ManagedConfiguration | null> {
    const details = { relayId, mcp: operation.name };
    try {
      const result = await this.options.connections.manage(relayId, requestId, operation);
      if (result.status === 'done') {
        if (operation.action !== 'read') {
          onSaved(details);
        }
        return result.configuration;
      }
      const errors = {
        not_allowed: mcpErrors.managementNotAllowed,
        name_taken: mcpErrors.mcpNameTaken,
        not_found: mcpErrors.configurationNotFound,
        changed: mcpErrors.configurationChanged,
        invalid: mcpErrors.invalidConfiguration,
        failed: mcpErrors.relayChangeFailed,
        secret_missing: (): HttpProblem => mcpErrors.secretsMissing(result.secretNames ?? []),
        secret_not_readable: mcpErrors.secretNotReadable,
      };
      throw errors[result.code]();
    } catch (error) {
      if (error instanceof HttpProblem && error.code === relayErrors.managementUnknown().code) {
        onSaved(details);
      }
      throw error;
    }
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

/** Maps the protocol entry to the configuration property of the owner API. */
function toConfigurationResponse(state: ManagedConfiguration): McpConfigurationResponse {
  const { transport, headerNames, revision, secretNames = [] } = state;
  const fields = { transport, headerNames, revision, secretNames, envNames: state.envNames ?? [] };
  return state.hidden
    ? { ...fields, hidden: true, configuration: null }
    : { ...fields, hidden: false, configuration: state.entry };
}

/** Detects target changes while ignoring header and encrypted secret changes. */
function changesExposedTarget(previous: ManagedEntry, next: ManagedEntry): boolean {
  if ('command' in previous && 'command' in next) {
    return (
      previous.command !== next.command ||
      !isDeepStrictEqual(previous.args ?? [], next.args ?? []) ||
      !isDeepStrictEqual(previous.env ?? {}, next.env ?? {})
    );
  }
  if ('url' in previous && 'url' in next) {
    return previous.url !== next.url || previous.type !== next.type;
  }
  return true;
}
