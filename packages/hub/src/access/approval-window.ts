import type { Logger } from 'pino';
import type { AuditLog } from '../audit/audit-log.ts';
import { HttpProblem } from '../http/problem.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import { canRemember } from './client-app.ts';
import type { Credential, CredentialRepository } from './credential-repository.ts';
import type { Mcp, McpRepository } from './mcp-repository.ts';

const WINDOW_MS = 10 * 60_000;

export interface ApprovalWindowState {
  status: 'open' | 'ended';
  expiresAt: string;
  /** Null means every exposed MCP. */
  mcpIds: string[] | null;
  /** The client apps that got access through this window. */
  grantIds: string[];
}

export interface ApprovalWindowOptions {
  mcps: McpRepository;
  credentials: CredentialRepository;
  hubSettings: HubSettingsStore;
  audit: AuditLog;
  logger: Logger;
}

/**
 * For a short time, client apps of the owner get access without waiting (BE-47).
 * It exists only in memory, so a restart of the Hub always ends it.
 */
export class ApprovalWindow {
  readonly #options: ApprovalWindowOptions;
  #window: Omit<ApprovalWindowState, 'status'> | null = null;

  constructor(options: ApprovalWindowOptions) {
    this.#options = options;
  }

  async open(mcpIds: string[] | null): Promise<ApprovalWindowState> {
    // Before the first login, the Hub does not know which account belongs to the owner.
    if (!(await this.#options.hubSettings.find())?.ownerUserId) {
      throw new HttpProblem(409, 'owner_login_needed', 'The owner must log in to the Hub once before this.');
    }
    for (const id of mcpIds ?? []) {
      if (!(await this.#options.mcps.findById(id))) {
        throw new HttpProblem(422, 'validation_failed', 'One or more fields are not valid.', {
          errors: [{ field: 'mcpIds', message: `There is no MCP with the ID "${id}".` }],
        });
      }
    }
    this.#window = { expiresAt: new Date(Date.now() + WINDOW_MS).toISOString(), mcpIds, grantIds: [] };
    this.#options.logger.warn(
      { event: 'approval_window_opened', expiresAt: this.#window.expiresAt, mcpIds },
      'New client apps of the owner get access without waiting',
    );
    return this.get();
  }

  get(): ApprovalWindowState {
    if (!this.#window) {
      throw new HttpProblem(404, 'approval_window_not_found', 'There is no approval window.');
    }
    return { status: this.#isOpen() ? 'open' : 'ended', ...this.#window };
  }

  close(): void {
    this.get();
    this.#window = null;
    this.#options.logger.info({ event: 'approval_window_closed' }, 'New client apps must wait for approval again');
  }

  /** Gives the app access to the MCP that it asks for, and to nothing else. A blocked app stays blocked. */
  async admit(grant: Credential, mcp: Mcp, requestId: string): Promise<Credential> {
    const isNew = grant.status === 'pending' || !grant.access.some(({ mcpId }) => mcpId === mcp.id);
    if (grant.status === 'revoked' || !isNew || !this.#covers(mcp)) {
      return grant;
    }
    const { credentials, hubSettings, mcps, audit, logger } = this.#options;
    if (grant.userId !== (await hubSettings.find())?.ownerUserId) {
      return grant;
    }
    const toolIds = (await mcps.listTools(mcp.id)).map(({ id }) => id);
    // The window can end while the lines above wait for the database.
    if (!this.#covers(mcp)) {
      return grant;
    }
    const { id, name, clientId, redirectUris } = grant;
    this.#window!.grantIds = [...new Set([...this.#window!.grantIds, id])];
    const admitted = await credentials.admit(id, { mcpId: mcp.id, toolIds, rememberApp: canRemember(redirectUris) });
    if (!admitted) {
      return grant;
    }
    audit.recordOwnerChange({
      event: 'client_admitted',
      requestId,
      actor: 'approval_window',
      resourceId: id,
      details: { name, clientId, redirectUris, mcp: mcp.name },
    });
    logger.warn(
      { event: 'client_admitted', requestId, credentialId: id, clientId, clientName: name, mcp: mcp.name },
      'A client app got access through the approval window',
    );
    return admitted;
  }

  #isOpen(): boolean {
    return this.#window !== null && Date.parse(this.#window.expiresAt) > Date.now();
  }

  #covers({ id }: Mcp): boolean {
    return this.#isOpen() && (this.#window!.mcpIds?.includes(id) ?? true);
  }
}
