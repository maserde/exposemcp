import { httpErrors } from '@exposemcp/hub/http/http-errors.ts';
import type { AuthKitMcpIdentity, WorkOsConnection } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import type { AutoApproval } from '@exposemcp/hub/modules/auto-approval/auto-approval.ts';
import { hashApiKey, isApiKey } from '@exposemcp/hub/modules/credentials/api-key.ts';
import { isSameApp } from '@exposemcp/hub/modules/credentials/client-app.ts';
import { isClientDisconnected } from '@exposemcp/hub/modules/credentials/client-connection.ts';
import type {
  CredentialMetadata,
  CredentialRepository,
} from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import { credentialErrors } from '@exposemcp/hub/modules/credentials/credentials-errors.ts';
import { mcpResourceUrl } from '@exposemcp/hub/modules/external-resources/mcp-address.ts';
import type { Mcp, McpRepository } from '@exposemcp/hub/modules/mcps/mcp-repository.ts';
import type { UserRepository } from '@exposemcp/hub/modules/users/user-repository.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import type { CallAccess } from './mcp-endpoint.ts';
import {
  CREDENTIAL_LAST_USED_INTERVAL_MS,
  MAX_PENDING_CLIENTS,
  mcpAuthorizationLogEvents,
} from './mcp-endpoint-constants.ts';
import { mcpAuthorizationErrors } from './mcp-endpoint-errors.ts';

interface ResolvedMcpCredential {
  credential: CredentialMetadata;
  isOwner: boolean;
  listedId: string | null;
  isNew: boolean;
  issuedAt: string | null;
}

export interface McpAuthorizerOptions {
  mcps: McpRepository;
  credentials: CredentialRepository;
  workos: WorkOsConnection;
  autoApproval: AutoApproval;
  users: UserRepository;
  hubSettings: HubSettingsStore;
  logger: Logger;
}

/** Decides for every request which credential it uses, and what this credential may do with the MCP (BE-09, BE-19). */
export class McpAuthorizer {
  private readonly options: McpAuthorizerOptions;

  constructor(options: McpAuthorizerOptions) {
    this.options = options;
  }

  /** Every exposed MCP has its own hostname (BE-39). A hidden MCP looks the same as one that does not exist. */
  async findMcp({ hostname }: FastifyRequest): Promise<Mcp> {
    const mcp = await this.options.mcps.findByHostname(hostname.toLowerCase());
    if (!mcp?.exposed) {
      throw httpErrors.addressNotFound();
    }
    return mcp;
  }

  /** Authorizes an exposed MCP request and returns the credential context and allowed-tool check. */
  async authorize(request: FastifyRequest): Promise<CallAccess> {
    const mcp = await this.findMcp(request);
    const { credential, isOwner, listedId, isNew, issuedAt } = await this.findCredential(request, mcp);
    const { credentials, autoApproval } = this.options;
    let access = await credentials.callAccess(credential.id, mcp.id, isOwner);
    if (
      isOwner &&
      access &&
      access.status !== 'revoked' &&
      (access.status === 'pending' || !access.hasCredentialMcpGrant)
    ) {
      if (await autoApproval.admitOwner(credential, mcp, request.id)) {
        access = await credentials.callAccess(credential.id, mcp.id, isOwner);
      }
    }
    if (credential.type === 'api_key' && (!access || access.status === 'revoked')) {
      throw mcpAuthorizationErrors.credentialRequired(mcp.hostname);
    }
    if (!access || access.status === 'revoked' || (listedId !== null && access.listedId !== listedId)) {
      throw credentialErrors.credentialAccessDenied();
    }
    requireCurrentClientLogin(access.disconnectedAt, issuedAt, mcp.hostname);
    if (access.status === 'pending') {
      if (isNew) {
        const { id: credentialId, name: clientName, userEmail, clientId } = credential;
        this.options.logger.warn(
          {
            event: mcpAuthorizationLogEvents.clientNeedsApproval.event,
            requestId: request.id,
            credentialId,
            clientId,
            clientName,
            userEmail,
            mcp: mcp.name,
          },
          mcpAuthorizationLogEvents.clientNeedsApproval.message,
        );
      }
      if (access.listedId !== null) {
        throw credentialErrors.credentialAccessDenied();
      }
      throw mcpAuthorizationErrors.clientNotApproved(credential.id);
    }
    // A migrated client must not fall back to its saved grants when the listed identity cannot be linked.
    if (
      access.requiresLink ||
      (access.listedId === null ? !access.hasCredentialMcpGrant : !access.allowedToolNames.length)
    ) {
      throw credentialErrors.credentialAccessDenied();
    }
    const now = Date.now();
    const cutoff = new Date(now - CREDENTIAL_LAST_USED_INTERVAL_MS).toISOString();
    if (isClientDisconnected(access) || access.lastUsedAt === null || access.lastUsedAt <= cutoff) {
      try {
        await credentials.markUsed(credential.id, new Date(now).toISOString(), cutoff, issuedAt);
      } catch (error) {
        this.options.logger.error(
          {
            event: mcpAuthorizationLogEvents.credentialLastUsedFailed.event,
            requestId: request.id,
            credentialId: credential.id,
            error,
          },
          mcpAuthorizationLogEvents.credentialLastUsedFailed.message,
        );
      }
    }
    const allowed = new Set(access.allowedToolNames);
    return {
      relayId: mcp.relayId,
      mcp: mcp.name,
      mcpId: mcp.id,
      userEmail:
        credential.type === 'oauth_grant'
          ? ((access.listedEmail ?? credential.userEmail)?.toLowerCase() ?? null)
          : null,
      credentialType: credential.type,
      credentialId: credential.id,
      credentialName: credential.name,
      clientId: credential.clientId,
      logInputs: mcp.logInputs,
      allows: (tool: string): boolean => allowed.has(tool),
    };
  }

  /** Resolves a bearer credential and may register a client or link a listed user. */
  private async findCredential({ headers, id }: FastifyRequest, mcp: Mcp): Promise<ResolvedMcpCredential> {
    const token = /^Bearer (\S+)$/i.exec(headers.authorization ?? '')?.[1];
    if (!token) {
      throw mcpAuthorizationErrors.credentialRequired(mcp.hostname);
    }
    if (isApiKey(token)) {
      return {
        credential: await this.findApiKey(token, mcp),
        isOwner: false,
        listedId: null,
        isNew: false,
        issuedAt: null,
      };
    }
    const user = await this.options.workos.verifyMcpToken(token, mcpResourceUrl(mcp.hostname!), id);
    if (!user) {
      throw mcpAuthorizationErrors.credentialRequired(mcp.hostname);
    }
    const { credentials, autoApproval, logger, users, workos, hubSettings } = this.options;
    const settings = await hubSettings.find();
    const isOwner = user.userId === settings?.ownerUserId;
    const known = (await credentials.findClient(user.userId, user.clientId)) ?? (await this.recognizeApp(user, mcp));
    if (known?.status === 'revoked') {
      throw credentialErrors.credentialAccessDenied();
    }
    requireCurrentClientLogin(known?.disconnectedAt ?? null, user.issuedAt, mcp.hostname);
    let listed = isOwner ? undefined : await users.findLinked(user.userId);
    const candidates =
      !isOwner && !listed ? await users.unlinked(known?.status === 'active' ? user.userId : undefined) : [];
    // First registration still records the contact email for the released client API (BE-09).
    const profile = candidates.length || (!known && !listed) ? await workos.findUser(user.userId) : undefined;
    const candidate = profile?.emailVerified
      ? candidates.find(({ email }) => email === profile.email.toLowerCase())
      : undefined;
    if (candidate && profile) {
      const linked = await users.link(candidate.id, user.userId, profile.name, profile.pictureUrl);
      if (linked) {
        logger.info(
          {
            event: mcpAuthorizationLogEvents.userLinked.event,
            requestId: id,
            userId: linked.id,
            userEmail: linked.email,
          },
          mcpAuthorizationLogEvents.userLinked.message,
        );
      }
      listed = linked ?? (await users.findLinked(user.userId));
      if (!listed) {
        throw credentialErrors.credentialAccessDenied();
      }
    }
    const client =
      known ?? (await this.requestApproval(user, mcp, listed?.email ?? profile?.email ?? null, listed?.id));
    const credential = { ...client, clientId: user.clientId };
    if (listed) {
      await autoApproval.admitListed(credential, listed, mcp, id);
    }
    return { credential, isOwner, listedId: listed?.id ?? null, isNew: known === null, issuedAt: user.issuedAt };
  }

  /** Reads API-key metadata and rejects keys without a valid future expiry. */
  private async findApiKey(key: string, mcp: Mcp): Promise<CredentialMetadata> {
    const credential = await this.options.credentials.findKeyMetadata(hashApiKey(key));
    const expiresAt = Date.parse(credential?.expiresAt ?? '');
    if (!credential || credential.status === 'revoked' || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      throw mcpAuthorizationErrors.credentialRequired(mcp.hostname);
    }
    return credential;
  }

  /** Some apps, such as Gemini, register again each time. The owner can let them keep their access (BE-46). */
  private async recognizeApp({ userId, clientId }: AuthKitMcpIdentity, mcp: Mcp): Promise<CredentialMetadata | null> {
    const { credentials, workos, logger } = this.options;
    const remembered = await credentials.listRemembered(userId);
    if (remembered.length === 0) {
      return null;
    }
    const app = await workos.findClientApp(clientId);
    const client = remembered.find(({ redirectUris }) => isSameApp(redirectUris, app?.redirectUris ?? []));
    if (!client) {
      return null;
    }
    await credentials.addRegistration(client.id, userId, clientId);
    logger.warn(
      {
        event: mcpAuthorizationLogEvents.clientRecognized.event,
        credentialId: client.id,
        clientId,
        clientName: client.name,
        mcp: mcp.name,
      },
      mcpAuthorizationLogEvents.clientRecognized.message,
    );
    return client;
  }

  /** Registers an app once; listed users do not use the manual waiting-list quota. */
  private async requestApproval(
    { userId, clientId }: AuthKitMcpIdentity,
    mcp: Mcp,
    userEmail: string | null,
    listedUserId?: string,
  ): Promise<CredentialMetadata> {
    const { credentials, workos } = this.options;
    if (listedUserId === undefined && (await credentials.countPending()) >= MAX_PENDING_CLIENTS) {
      throw mcpAuthorizationErrors.tooManyPendingClients();
    }
    const app = await workos.findClientApp(clientId);
    const client = {
      name: app?.name ?? clientId,
      userId,
      userEmail,
      clientId,
      redirectUris: app?.redirectUris ?? [],
      requestedMcpId: mcp.id,
      listedUserId,
    };
    // Several first requests can arrive at the same time. Only one of them creates the client.
    return credentials.createPendingClient(client).catch(async (error: unknown) => {
      const existing = await credentials.findClient(userId, clientId);
      if (!existing) {
        throw error;
      }
      return existing;
    });
  }
}

/** Requires a login from a later whole second than the disconnect before using existing grants. */
function requireCurrentClientLogin(
  disconnectedAt: string | null,
  issuedAt: string | null,
  hostname: string | null,
): void {
  if (disconnectedAt !== null && (issuedAt === null || issuedAt <= disconnectedAt)) {
    throw mcpAuthorizationErrors.credentialRequired(hostname);
  }
}
