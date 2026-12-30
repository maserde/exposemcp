import { accessGrantErrors } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';
import type { McpRepository } from '@exposemcp/hub/modules/mcps/mcp-repository.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import type { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import type { Logger } from 'pino';
import { z } from 'zod';
import { AUTO_APPROVAL_SETTING, autoApprovalLogEvents } from './auto-approval-constants.ts';
import { autoApprovalErrors } from './auto-approval-errors.ts';

const savedSchema = z.object({
  /** After a setup with another owner, the choice of the old owner must not count. */
  ownerUserId: z.string(),
  mcpIds: z.array(z.string()).nullable(),
});

export interface AutoApprovalState {
  enabled: boolean;
  /** Null means every exposed MCP. */
  mcpIds: string[] | null;
}

export interface AutoApprovalOptions {
  settings: SettingsRepository;
  mcps: McpRepository;
  hubSettings: HubSettingsStore;
  logger: Logger;
}

/** Preserves the v1 switch without using it to decide client access. */
export class AutoApproval {
  private readonly options: AutoApprovalOptions;

  /** Shares the Hub configuration and MCP catalog. */
  constructor(options: AutoApprovalOptions) {
    this.options = options;
  }

  /** Returns only the current owner's saved choice. */
  async get(): Promise<AutoApprovalState> {
    const saved = savedSchema.nullable().parse(await this.options.settings.find(AUTO_APPROVAL_SETTING));
    const enabled = saved !== null && saved.ownerUserId === (await this.ownerUserId());

    return { enabled, mcpIds: enabled ? saved.mcpIds : null };
  }

  /** Saves the legacy switch for the current owner. */
  async turnOn(mcpIds: string[] | null): Promise<AutoApprovalState> {
    const { settings, mcps, logger } = this.options;
    const ownerUserId = await this.ownerUserId();
    // Before the first login, the Hub does not know which account belongs to the owner.
    if (!ownerUserId) {
      throw autoApprovalErrors.ownerLoginNeeded();
    }

    if (mcpIds?.length) {
      const known = new Set((await mcps.list()).map(({ id }) => id));
      const missing = mcpIds.find((id) => !known.has(id));
      if (missing !== undefined) {
        throw accessGrantErrors.unknownMcp('mcpIds', missing);
      }
    }

    await settings.save(AUTO_APPROVAL_SETTING, { ownerUserId, mcpIds });
    logger.warn(
      { event: autoApprovalLogEvents.autoApprovalOn.event, mcpIds },
      autoApprovalLogEvents.autoApprovalOn.message,
    );

    return this.get();
  }

  /** Clears the legacy switch without revoking grants. */
  async turnOff(): Promise<void> {
    await this.options.settings.delete(AUTO_APPROVAL_SETTING);
    this.options.logger.info(
      { event: autoApprovalLogEvents.autoApprovalOff.event },
      autoApprovalLogEvents.autoApprovalOff.message,
    );
  }

  /** Returns the configured owner ID, or null before the Hub knows it. */
  private async ownerUserId(): Promise<string | null> {
    return (await this.options.hubSettings.find())?.ownerUserId ?? null;
  }
}
