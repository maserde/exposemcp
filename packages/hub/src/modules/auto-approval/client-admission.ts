import { auditActors } from '@exposemcp/hub/audit/audit-constants.ts';
import type { AuditLog } from '@exposemcp/hub/audit/audit-log.ts';
import { isSameApp } from '@exposemcp/hub/modules/credentials/client-app.ts';
import type {
  CredentialMetadata,
  CredentialRepository,
  NewClient,
} from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import type { Mcp, McpRepository } from '@exposemcp/hub/modules/mcps/mcp-repository.ts';
import type { User, UserRepository } from '@exposemcp/hub/modules/users/user-repository.ts';
import type { Logger } from 'pino';
import { autoApprovalAuditEvents, autoApprovalLogEvents } from './auto-approval-constants.ts';

interface RegistrationResult {
  client: CredentialMetadata;
  created: boolean;
}

interface AdmissionOptions {
  users: UserRepository;
  mcps: McpRepository;
  credentials: CredentialRepository;
  audit: AuditLog;
  logger: Logger;
}

/** Admits owner clients at consent and listed clients after the request has linked their account. */
export class ClientAdmission {
  private readonly options: AdmissionOptions;

  /** Shares the Hub repositories and audit destinations. */
  constructor(options: AdmissionOptions) {
    this.options = options;
  }

  /** Prefers a stable account link over a verified email match. */
  async entryCreatedAt(userId: string, verifiedEmail: string | null): Promise<string | null> {
    const { users } = this.options;
    const linked = await users.findLinked(userId);
    if (linked) {
      return linked.createdAt;
    }

    if (verifiedEmail === null) {
      return null;
    }

    const [candidate] = await users.unlinked(undefined, verifiedEmail);

    return candidate?.email === verifiedEmail ? candidate.createdAt : null;
  }

  /** Attaches a registration to the most recently changed app with matching public redirects. */
  private async recognizeApp(
    { userId, clientId, redirectUris }: Pick<NewClient, 'userId' | 'clientId' | 'redirectUris'>,
    mcp: Mcp,
    requestId: string,
  ): Promise<CredentialMetadata | null> {
    const { credentials, logger } = this.options;
    const candidates = await credentials.listRegistrationCandidates(userId);
    const client = candidates.find((saved) => isSameApp(saved.redirectUris, redirectUris));
    if (!client) {
      return null;
    }

    await credentials.addRegistration(client.id, userId, clientId);

    const { event, message } = autoApprovalLogEvents.clientRecognized;
    logger.warn(
      { event, requestId, credentialId: client.id, clientId, clientName: client.name, mcp: mcp.name },
      message,
    );

    return client;
  }

  /** Recovers the winning registration when two first connections race. */
  private async register(
    input: NewClient,
    mcp: Mcp,
    requestId: string,
    toolIds: string[],
  ): Promise<RegistrationResult> {
    const { credentials } = this.options;
    let created: CredentialMetadata;

    try {
      created = await credentials.createAdmittedClient(input, {
        mcpId: mcp.id,
        toolIds,
      });
    } catch (error) {
      const existing = await credentials.findClient(input.userId, input.clientId);
      if (!existing) {
        throw error;
      }

      return { client: existing, created: false };
    }

    this.record(created, mcp, requestId);

    return { client: created, created: true };
  }

  /** Resolves a listed registration only after the account link is established. */
  async listedClient(
    input: NewClient & { listedUserId: string },
    mcp: Mcp,
    requestId: string,
  ): Promise<CredentialMetadata> {
    const recognized = await this.recognizeApp(input, mcp, requestId);
    if (recognized) {
      return recognized;
    }

    return (await this.register(input, mcp, requestId, [])).client;
  }

  /** Adds only a missing MCP and never replaces an existing selection of tools. */
  async admitOwner(input: NewClient, mcp: Mcp, requestId: string): Promise<'admitted' | 'blocked' | 'noTools'> {
    const { credentials, mcps, logger } = this.options;
    const { userId, clientId } = input;
    const known = (await credentials.findClient(userId, clientId)) ?? (await this.recognizeApp(input, mcp, requestId));
    if (known?.status === 'revoked') {
      return 'blocked';
    }

    const toolIds = (await mcps.listTools(mcp.id)).map(({ id }) => id);
    if (!toolIds.length) {
      const { event, message } = autoApprovalLogEvents.clientNotAdmitted;
      logger.warn({ event, requestId, clientId, mcp: mcp.name }, message);

      return 'noTools';
    }

    const { client, created } = known
      ? { client: known, created: false }
      : await this.register(input, mcp, requestId, toolIds);
    if (created) {
      return 'admitted';
    }

    const admitted = await credentials.admit(client.id, {
      mcpId: mcp.id,
      toolIds,
    });
    if (!admitted) {
      const access = await credentials.callAccess(client.id, mcp.id, true);

      return access?.status === 'active' && access.hasCredentialMcpGrant ? 'admitted' : 'blocked';
    }

    this.record({ ...admitted, clientId }, mcp, requestId);

    return 'admitted';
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

    const admitted = await this.options.credentials.admitListed(client.id, user.id, user.email);

    if (admitted) {
      this.record({ ...admitted, clientId: client.clientId }, mcp, requestId);
    }
  }

  /** Records the actual registration and redirects used for admission. */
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
        redirectUris,
        mcp: mcp.name,
      },
      autoApprovalLogEvents.clientAdmitted.message,
    );
  }
}
