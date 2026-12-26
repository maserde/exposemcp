import type { Logger } from 'pino';
import { z } from 'zod';
import type { AuditLog } from '../audit/audit-log.ts';
import { HttpProblem } from '../http/problem.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import type { SettingsRepository } from '../settings/settings-repository.ts';
import type { WorkOsConnection } from '../workos/workos-connection.ts';
import { canRemember } from './client-app.ts';
import type { Credential, CredentialRepository } from './credential-repository.ts';
import type { Mcp, McpRepository } from './mcp-repository.ts';
import type { UserRepository } from './user-repository.ts';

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
  users: UserRepository;
  workos: WorkOsConnection;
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

  /** Gives the app access to the MCP that it asks for, and to nothing else. A blocked app stays blocked. */
  async admit(client: Credential, mcp: Mcp, requestId: string): Promise<Credential> {
    const isNew = client.status === 'pending' || !client.access.some(({ mcpId }) => mcpId === mcp.id);
    if (client.status === 'revoked' || !isNew) {
      return client;
    }
    const { credentials, mcps, audit, logger } = this.#options;
    const isOwner = client.userId === (await this.#ownerUserId());
    const allowedEmail = isOwner ? null : await this.#findAllowedEmail(client, mcp);
    if (!isOwner && allowedEmail === null) {
      return client;
    }
    const toolIds = (await mcps.listTools(mcp.id)).map(({ id }) => id);
    // Checked last, because the owner can turn it off while the lines above wait for the database.
    if (isOwner && !(await this.#isOnFor(mcp))) {
      return client;
    }
    const { id, name, clientId, redirectUris } = client;
    // Only tools that are known now would be allowed, so the app would get access to nothing (BE-59).
    if (toolIds.length === 0) {
      logger.warn(
        { event: 'client_not_admitted', requestId, credentialId: id, clientId, clientName: name, mcp: mcp.name },
        'A client app must wait, because the MCP has no known tools yet',
      );
      return client;
    }
    const admitted = await credentials.admit(id, {
      mcpId: mcp.id,
      toolIds,
      rememberApp: canRemember(redirectUris),
      allowedEmail,
    });
    if (!admitted) {
      return client;
    }
    audit.recordOwnerChange({
      event: 'client_admitted',
      requestId,
      actor: 'auto_approval',
      resourceId: id,
      details: { name, clientId, redirectUris, mcp: mcp.name, userEmail: admitted.userEmail },
    });
    logger.warn(
      { event: 'client_admitted', requestId, credentialId: id, clientId, clientName: name, mcp: mcp.name },
      'A client app got access through auto-approval',
    );
    return admitted;
  }

  async #isOnFor({ id }: Mcp): Promise<boolean> {
    const { enabled, mcpIds } = await this.get();
    return enabled && (mcpIds === null || mcpIds.includes(id));
  }

  /** Returns the email only when WorkOS says that it is verified, and it is on the list for this MCP. */
  async #findAllowedEmail({ userId }: Credential, mcp: Mcp): Promise<string | null> {
    const { users, workos } = this.#options;
    // Most MCPs have no users, and then WorkOS does not need to be asked.
    if (!userId || !(await users.hasMcp(mcp.id))) {
      return null;
    }
    const user = await workos.findUser(userId);
    const email = user.email.toLowerCase();
    return user.emailVerified && (await users.isAllowed(email, mcp.id)) ? email : null;
  }

  async #ownerUserId(): Promise<string | null> {
    return (await this.#options.hubSettings.find())?.ownerUserId ?? null;
  }
}
