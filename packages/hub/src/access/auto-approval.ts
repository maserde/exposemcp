import type { Logger } from 'pino';
import { z } from 'zod';
import type { AuditLog } from '../audit/audit-log.ts';
import { HttpProblem } from '../http/problem.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import type { SettingsRepository } from '../settings/settings-repository.ts';
import { canRemember } from './client-app.ts';
import type { CredentialMetadata, CredentialRepository } from './credential-repository.ts';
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

/** Lets client apps in without waiting: those of the owner while the switch is on (BE-57), and those of the users on the list (BE-60). */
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

  /** Preserves owner-only, per-client auto-approval (BE-57). */
  async admitOwner(client: CredentialMetadata, mcp: Mcp, requestId: string): Promise<boolean> {
    const { credentials, mcps, logger } = this.#options;
    const toolIds = (await mcps.listTools(mcp.id)).map(({ id }) => id);
    // Checked last, because the owner can turn it off while the lines above wait for the database.
    if (!(await this.#isOnFor(mcp))) {
      return false;
    }
    if (!toolIds.length) {
      logger.warn(
        {
          event: 'client_not_admitted',
          requestId,
          credentialId: client.id,
          clientId: client.clientId,
          clientName: client.name,
          mcp: mcp.name,
        },
        'A client app must wait, because the MCP has no known tools yet',
      );
      return false;
    }
    const admitted = await credentials.admit(client.id, {
      mcpId: mcp.id,
      toolIds,
      rememberApp: canRemember(client.redirectUris),
    });
    if (admitted) {
      this.#record({ ...admitted, clientId: client.clientId }, mcp, requestId);
    }
    return true;
  }

  /** Listed clients become active independently of the requested MCP's grants (BE-62). */
  async admitListed(
    client: CredentialMetadata,
    user: { id: string; email: string },
    mcp: Mcp,
    requestId: string,
  ): Promise<void> {
    if (client.status !== 'pending') {
      return;
    }
    const admitted = await this.#options.credentials.admitListed(
      client.id,
      user.id,
      user.email,
      canRemember(client.redirectUris),
    );
    if (admitted) {
      this.#record({ ...admitted, clientId: client.clientId }, mcp, requestId);
    }
  }

  /** Keeps the released admission audit event for both sources. */
  #record({ id, name, clientId, redirectUris, userEmail }: CredentialMetadata, mcp: Mcp, requestId: string): void {
    const { audit, logger } = this.#options;
    audit.recordOwnerChange({
      event: 'client_admitted',
      requestId,
      actor: 'auto_approval',
      resourceId: id,
      details: { name, clientId, redirectUris, mcp: mcp.name, userEmail },
    });
    logger.warn(
      { event: 'client_admitted', requestId, credentialId: id, clientId, clientName: name, mcp: mcp.name },
      'A client app got access through auto-approval',
    );
  }

  async #isOnFor({ id }: Mcp): Promise<boolean> {
    const { enabled, mcpIds } = await this.get();
    return enabled && (mcpIds === null || mcpIds.includes(id));
  }

  async #ownerUserId(): Promise<string | null> {
    return (await this.#options.hubSettings.find())?.ownerUserId ?? null;
  }
}
