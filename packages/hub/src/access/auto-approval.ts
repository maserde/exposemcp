import type { Logger } from 'pino';
import { z } from 'zod';
import type { AuditLog } from '../audit/audit-log.ts';
import { HttpProblem } from '../http/problem.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import type { SettingsRepository } from '../settings/settings-repository.ts';
import { canRemember } from './client-app.ts';
import type { Credential, CredentialRepository } from './credential-repository.ts';
import type { Mcp, McpRepository } from './mcp-repository.ts';

const NAME = 'auto_approval';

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

/** While this is on, client apps of the owner get access without waiting (BE-57). It stays on after a restart. */
export class AutoApproval {
  readonly #options: AutoApprovalOptions;

  constructor(options: AutoApprovalOptions) {
    this.#options = options;
  }

  async get(): Promise<AutoApprovalState> {
    const saved = savedSchema.nullable().parse(await this.#options.settings.find(NAME));
    const enabled = saved !== null && saved.ownerUserId === (await this.#ownerUserId());
    return { enabled, mcpIds: enabled ? saved.mcpIds : null };
  }

  async turnOn(mcpIds: string[] | null): Promise<AutoApprovalState> {
    const { settings, mcps, logger } = this.#options;
    const ownerUserId = await this.#ownerUserId();
    // Before the first login, the Hub does not know which account belongs to the owner.
    if (!ownerUserId) {
      throw new HttpProblem(409, 'owner_login_needed', 'The owner must log in to the Hub once before this.');
    }
    for (const id of mcpIds ?? []) {
      if (!(await mcps.findById(id))) {
        throw new HttpProblem(422, 'validation_failed', 'One or more fields are not valid.', {
          errors: [{ field: 'mcpIds', message: `There is no MCP with the ID "${id}".` }],
        });
      }
    }
    await settings.save(NAME, { ownerUserId, mcpIds });
    logger.warn({ event: 'auto_approval_on', mcpIds }, 'New client apps of the owner get access without waiting');
    return this.get();
  }

  async turnOff(): Promise<void> {
    await this.#options.settings.delete(NAME);
    this.#options.logger.info({ event: 'auto_approval_off' }, 'New client apps must wait for approval');
  }

  /** Gives the app access to the MCP that it asks for, and to nothing else. A blocked app stays blocked. */
  async admit(grant: Credential, mcp: Mcp, requestId: string): Promise<Credential> {
    const isNew = grant.status === 'pending' || !grant.access.some(({ mcpId }) => mcpId === mcp.id);
    if (grant.status === 'revoked' || !isNew) {
      return grant;
    }
    const { credentials, mcps, audit, logger } = this.#options;
    if (grant.userId !== (await this.#ownerUserId())) {
      return grant;
    }
    const toolIds = (await mcps.listTools(mcp.id)).map(({ id }) => id);
    // Checked last, because the owner can turn it off while the lines above wait for the database.
    const { enabled, mcpIds } = await this.get();
    if (!enabled || (mcpIds && !mcpIds.includes(mcp.id))) {
      return grant;
    }
    const { id, name, clientId, redirectUris } = grant;
    // Only tools that are known now would be allowed, so the app would get access to nothing (BE-59).
    if (toolIds.length === 0) {
      logger.warn(
        { event: 'client_not_admitted', requestId, credentialId: id, clientId, clientName: name, mcp: mcp.name },
        'A client app must wait, because the MCP has no known tools yet',
      );
      return grant;
    }
    const admitted = await credentials.admit(id, { mcpId: mcp.id, toolIds, rememberApp: canRemember(redirectUris) });
    if (!admitted) {
      return grant;
    }
    audit.recordOwnerChange({
      event: 'client_admitted',
      requestId,
      actor: 'auto_approval',
      resourceId: id,
      details: { name, clientId, redirectUris, mcp: mcp.name },
    });
    logger.warn(
      { event: 'client_admitted', requestId, credentialId: id, clientId, clientName: name, mcp: mcp.name },
      'A client app got access through auto-approval',
    );
    return admitted;
  }

  async #ownerUserId(): Promise<string | null> {
    return (await this.#options.hubSettings.find())?.ownerUserId ?? null;
  }
}
