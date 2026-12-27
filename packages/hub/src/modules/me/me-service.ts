import { auditActors, auditFileLogEvents } from '@exposemcp/hub/audit/audit-constants.ts';
import type { AuditLog } from '@exposemcp/hub/audit/audit-log.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import type { WorkOsConnection } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import { safeProviderError } from '@exposemcp/hub/integrations/workos/workos-error-details.ts';
import { isClientDisconnected } from '@exposemcp/hub/modules/credentials/client-connection.ts';
import type {
  CredentialMetadata,
  CredentialRepository,
  OwnClient,
  SignedInUser,
} from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import { loginErrors } from '@exposemcp/hub/modules/login/login-errors.ts';
import type { McpService, OwnMcp } from '@exposemcp/hub/modules/mcps/mcp-service.ts';
import type { User, UserRepository } from '@exposemcp/hub/modules/users/user-repository.ts';
import type { Logger } from 'pino';
import { ownClientLogEvents } from './me-constants.ts';
import { ownClientErrors } from './me-errors.ts';

type OwnProfile = Pick<User, 'id' | 'email' | 'name' | 'pictureUrl' | 'createdAt'>;

interface MeOptions {
  users: UserRepository;
  credentials: CredentialRepository;
  mcps: McpService;
  workos: WorkOsConnection;
  audit: AuditLog;
  logger: Logger;
}

/** Reads and changes only resources of a signed-in listed user. */
export class MeService {
  private readonly options: MeOptions;

  /** Shares the Hub repositories, catalog, WorkOS integration, and audit log. */
  constructor(options: MeOptions) {
    this.options = options;
  }

  /** Reads the user's saved profile rather than their latest WorkOS email. */
  async profile({ listedUserId, userId }: SignedInUser): Promise<OwnProfile> {
    const profile = await this.options.users.findOwnProfile(listedUserId, userId);
    if (!profile) {
      throw loginErrors.loginRequired();
    }
    return profile;
  }

  /** Returns only exposed MCPs and labels for tools the person can access. */
  async mcps({ listedUserId }: SignedInUser): Promise<OwnMcp[]> {
    return this.options.mcps.listAccessible(await this.options.users.effectiveAccess(listedUserId));
  }

  /** Reads the current account's connected clients without hydrating grants. */
  clients(user: SignedInUser): Promise<OwnClient[]> {
    return this.options.credentials.listOwnClients(user);
  }

  /** Revokes refresh capability at WorkOS before committing and auditing the local cutoff. */
  async disconnect(user: SignedInUser, id: string, requestId: string): Promise<void> {
    const { credentials, workos, logger, audit } = this.options;
    const {
      clientDisconnectStarted: start,
      clientDisconnectFailed: failure,
      clientDisconnectFinished: done,
    } = ownClientLogEvents;
    const context = { requestId, credentialId: id, listedUserId: user.listedUserId };
    logger.info({ ...context, event: start.event }, start.message);
    try {
      const client = await this.connectedClient(user, id);
      const registrations = new Set(await credentials.registrationIds(id, user.userId));
      if (client.clientId !== null) {
        registrations.add(client.clientId);
      }
      await workos.disconnectApplications(user.userId, registrations, requestId);
      if (!(await credentials.disconnect({ ...user, id, disconnectedAt: client.disconnectedAt }))) {
        await this.connectedClient(user, id);
        throw ownClientErrors.notFound();
      }
    } catch (error) {
      logger.warn(
        {
          ...context,
          event: failure.event,
          error: safeProviderError(error),
          code: error instanceof HttpProblem ? error.code : undefined,
        },
        failure.message,
      );
      throw error;
    }
    audit.recordChange({
      requestId,
      actor: auditActors.user,
      event: auditFileLogEvents.clientDisconnected,
      resourceId: id,
      details: { listedUserId: user.listedUserId },
    });
    logger.info({ ...context, event: done.event }, done.message);
  }

  /** Distinguishes an owned blocked client from an absent or disconnected one. */
  private async connectedClient(user: SignedInUser, id: string): Promise<CredentialMetadata> {
    const client = await this.options.credentials.findOwnClient(user, id);
    if (client?.status === 'revoked') {
      throw ownClientErrors.blocked();
    }
    if (!client || isClientDisconnected(client)) {
      throw ownClientErrors.notFound();
    }
    return client;
  }
}
