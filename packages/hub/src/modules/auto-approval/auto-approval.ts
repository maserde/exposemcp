import { auditActors } from '@exposemcp/hub/audit/audit-constants.ts';
import type { AuditLog } from '@exposemcp/hub/audit/audit-log.ts';
import { accessGrantErrors } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';
import { canRemember } from '@exposemcp/hub/modules/credentials/client-app.ts';
import type {
  CredentialMetadata,
  CredentialRepository,
} from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import type { Mcp, McpRepository } from '@exposemcp/hub/modules/mcps/mcp-repository.ts';
import type { User } from '@exposemcp/hub/modules/users/user-repository.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import type { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import type { Logger } from 'pino';
import { z } from 'zod';
import { AUTO_APPROVAL_SETTING, autoApprovalAuditEvents, autoApprovalLogEvents } from './auto-approval-constants.ts';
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
  credentials: CredentialRepository;
  hubSettings: HubSettingsStore;
  audit: AuditLog;
  logger: Logger;
}

/** Lets client apps in without waiting: those of the owner while the switch is on (BE-57), and those of the users on the list (BE-60). */
export class AutoApproval {
  private readonly options: AutoApprovalOptions;

  constructor(options: AutoApprovalOptions) {
    this.options = options;
  }

  /** Returns disabled auto-approval when no saved configuration belongs to the current owner. */
  async get(): Promise<AutoApprovalState> {
    const saved = savedSchema.nullable().parse(await this.options.settings.find(AUTO_APPROVAL_SETTING));
    const enabled = saved !== null && saved.ownerUserId === (await this.ownerUserId());
    return { enabled, mcpIds: enabled ? saved.mcpIds : null };
  }

  /** Enables auto-approval for future owner client requests, optionally restricted to selected MCPs. */
  async turnOn(mcpIds: string[] | null): Promise<AutoApprovalState> {
    const { settings, mcps, logger } = this.options;
    const ownerUserId = await this.ownerUserId();
    // Before the first login, the Hub does not know which account belongs to the owner.
    if (!ownerUserId) {
      throw autoApprovalErrors.ownerLoginNeeded();
    }
    for (const id of mcpIds ?? []) {
      if (!(await mcps.findById(id))) {
        throw accessGrantErrors.unknownMcp('mcpIds', id);
      }
    }
    await settings.save(AUTO_APPROVAL_SETTING, { ownerUserId, mcpIds });
    logger.warn(
      { event: autoApprovalLogEvents.autoApprovalOn.event, mcpIds },
      autoApprovalLogEvents.autoApprovalOn.message,
    );
    return this.get();
  }

  /** Disables future auto-approval without revoking existing grants. */
  async turnOff(): Promise<void> {
    await this.options.settings.delete(AUTO_APPROVAL_SETTING);
    this.options.logger.info(
      { event: autoApprovalLogEvents.autoApprovalOff.event },
      autoApprovalLogEvents.autoApprovalOff.message,
    );
  }

  /** Preserves owner-only, per-client auto-approval (BE-57). */
  async admitOwner(client: CredentialMetadata, mcp: Mcp, requestId: string): Promise<boolean> {
    const { credentials, mcps, logger } = this.options;
    const toolIds = (await mcps.listTools(mcp.id)).map(({ id }) => id);
    // Checked last, because the owner can turn it off while the lines above wait for the database.
    if (!(await this.isOnFor(mcp))) {
      return false;
    }
    if (!toolIds.length) {
      logger.warn(
        {
          event: autoApprovalLogEvents.clientNotAdmitted.event,
          requestId,
          credentialId: client.id,
          clientId: client.clientId,
          clientName: client.name,
          mcp: mcp.name,
        },
        autoApprovalLogEvents.clientNotAdmitted.message,
      );
      return false;
    }
    const admitted = await credentials.admit(client.id, {
      mcpId: mcp.id,
      toolIds,
      rememberApp: canRemember(client.redirectUris),
    });
    if (admitted) {
      this.record({ ...admitted, clientId: client.clientId }, mcp, requestId);
    }
    return true;
  }

  /** Listed clients become active independently of the requested MCP's grants (BE-62). */
  async admitListed(
    client: CredentialMetadata,
    user: Pick<User, 'id' | 'email'>,
    mcp: Mcp,
    requestId: string,
  ): Promise<void> {
    if (client.status !== 'pending') {
      return;
    }
    const admitted = await this.options.credentials.admitListed(
      client.id,
      user.id,
      user.email,
      canRemember(client.redirectUris),
    );
    if (admitted) {
      this.record({ ...admitted, clientId: client.clientId }, mcp, requestId);
    }
  }

  /** Records an audit event for client admission by either auto-approval path. */
  private record(
    { id, name, clientId, redirectUris, userEmail }: CredentialMetadata,
    mcp: Mcp,
    requestId: string,
  ): void {
    const { audit, logger } = this.options;
    audit.recordChange({
      event: autoApprovalAuditEvents.clientAdmitted,
      requestId,
      actor: auditActors.autoApproval,
      resourceId: id,
      details: { name, clientId, redirectUris, mcp: mcp.name, userEmail },
    });
    logger.warn(
      {
        event: autoApprovalLogEvents.clientAdmitted.event,
        requestId,
        credentialId: id,
        clientId,
        clientName: name,
        mcp: mcp.name,
      },
      autoApprovalLogEvents.clientAdmitted.message,
    );
  }

  /** Checks whether the current owner's auto-approval includes this MCP. */
  private async isOnFor({ id }: Mcp): Promise<boolean> {
    const { enabled, mcpIds } = await this.get();
    return enabled && (mcpIds === null || mcpIds.includes(id));
  }

  /** Returns the configured WorkOS owner ID, or null before the Hub knows it. */
  private async ownerUserId(): Promise<string | null> {
    return (await this.options.hubSettings.find())?.ownerUserId ?? null;
  }
}
