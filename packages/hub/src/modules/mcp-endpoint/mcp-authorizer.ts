import { httpErrors } from '@exposemcp/hub/http/http-errors.ts';
import { mcpResourceUrl } from '@exposemcp/hub/http/mcp-address.ts';
import type { ClientAdmission } from '@exposemcp/hub/modules/auto-approval/client-admission.ts';
import { hashApiKey, isApiKey } from '@exposemcp/hub/modules/credentials/api-key.ts';
import { isClientDisconnected } from '@exposemcp/hub/modules/credentials/client-connection.ts';
import type {
  AccessIdentity,
  CredentialCallAccess,
  CredentialMetadata,
  CredentialRepository,
} from '@exposemcp/hub/modules/credentials/credential-repository.ts';
import { credentialErrors } from '@exposemcp/hub/modules/credentials/credentials-errors.ts';
import {
  type EndpointTarget,
  type GroupLink,
  type McpRepository,
  targetFields,
} from '@exposemcp/hub/modules/mcps/mcp-repository.ts';
import type { McpGrant, OAuthService, VerifiedToken } from '@exposemcp/hub/modules/oauth/oauth-service.ts';
import type { ListedUserIdentity, UserRepository } from '@exposemcp/hub/modules/users/user-repository.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import type { CallAccess } from './mcp-endpoint.ts';
import { CREDENTIAL_LAST_USED_INTERVAL_MS, mcpAuthorizationLogEvents } from './mcp-endpoint-constants.ts';
import { mcpAuthorizationErrors } from './mcp-endpoint-errors.ts';

interface ResolvedMcpCredential {
  credential: CredentialMetadata;
  isOwner: boolean;
  listedId: string | null;
  issuedAt: string | null;
}

export interface McpAuthorizerOptions {
  mcps: McpRepository;
  credentials: CredentialRepository;
  oauth: OAuthService;
  hubSettings: HubSettingsStore;
  admission: ClientAdmission;
  users: UserRepository;
  logger: Logger;
}

/** Decides for every request which credential it uses, and what this credential may do with the MCP (BE-09, BE-19). */
export class McpAuthorizer {
  private readonly options: McpAuthorizerOptions;

  constructor(options: McpAuthorizerOptions) {
    this.options = options;
  }

  /** Resolves the same public resource for discovery and MCP calls without disclosing reserved addresses. */
  async findTarget(request: FastifyRequest): Promise<EndpointTarget> {
    const target = await this.options.mcps.findTarget(request.hostname.toLowerCase());
    if (!target) {
      throw httpErrors.addressNotFound();
    }

    return target;
  }

  /** Authorizes an exposed MCP request and returns the credential context and allowed-tool check. */
  async authorize(request: FastifyRequest): Promise<CallAccess> {
    const mcp = await this.findTarget(request);
    const resolved = await this.findCredential(request, mcp);
    if ('label' in mcp) {
      return this.authorizeGroup(mcp, resolved, request.id);
    }

    const { credential, isOwner, issuedAt } = resolved;
    const { credentials } = this.options;
    const access = await credentials.callAccess(credential.id, mcp.id, isOwner);

    requireActiveAccess(resolved, access, mcp.hostname);

    const granted = access.listedId === null ? access.hasCredentialMcpGrant : access.allowedToolNames.length > 0;
    if (!granted) {
      throw credentialErrors.credentialAccessDenied();
    }

    await this.recordUse(credential.id, access, issuedAt, request.id);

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

  /** Requires a nonempty intersection before visibility and Relay state can affect the list. */
  private async authorizeGroup(
    group: GroupLink,
    resolved: ResolvedMcpCredential,
    requestId: string,
  ): Promise<CallAccess> {
    const { credential, isOwner, issuedAt } = resolved;
    const access = await this.options.credentials.groupCallAccess(credential.id, group.id, group.hostname, isOwner);
    if (access?.linkId === null) {
      throw httpErrors.addressNotFound();
    }

    requireActiveAccess(resolved, access, group.hostname);

    const hasTools = Array.from(access.members.values()).some((member) => member.tools.size > 0);
    if (!hasTools) {
      throw credentialErrors.credentialAccessDenied();
    }

    await this.recordUse(credential.id, access, issuedAt, requestId);

    return {
      mcpId: group.id,
      mcp: group.name,
      hostname: group.hostname,
      label: group.label,
      members: access.members,
      credentialId: credential.id,
      credentialName: credential.name,
      credentialType: credential.type,
      userEmail: (access.listedEmail ?? credential.userEmail)?.toLowerCase() ?? null,
      clientId: credential.clientId,
    };
  }

  /** Updates last use without making an authorized call depend on that write. */
  private async recordUse(
    credentialId: string,
    access: Pick<CredentialCallAccess, 'lastUsedAt' | 'disconnectedAt'>,
    issuedAt: string | null,
    requestId: string,
  ): Promise<void> {
    const now = Date.now();
    const cutoff = new Date(now - CREDENTIAL_LAST_USED_INTERVAL_MS).toISOString();
    if (isClientDisconnected(access) || access.lastUsedAt === null || access.lastUsedAt <= cutoff) {
      try {
        await this.options.credentials.markUsed(credentialId, new Date(now).toISOString(), cutoff, issuedAt);
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : null;

        this.options.logger.error(
          {
            event: mcpAuthorizationLogEvents.credentialLastUsedFailed.event,
            requestId,
            credentialId,
            error:
              error instanceof Error
                ? { name: error.constructor.name, code, message: error.message }
                : { name: typeof error },
          },
          mcpAuthorizationLogEvents.credentialLastUsedFailed.message,
        );
      }
    }
  }

  /** Resolves a bearer credential and may register a client or link a listed user. */
  private async findCredential({ headers, id }: FastifyRequest, mcp: EndpointTarget): Promise<ResolvedMcpCredential> {
    const token = /^Bearer (\S+)$/i.exec(headers.authorization ?? '')?.[1];
    if (!token) {
      throw mcpAuthorizationErrors.credentialRequired(mcp.hostname);
    }

    if (isApiKey(token)) {
      return {
        credential: await this.findApiKey(token, mcp),
        isOwner: false,
        listedId: null,
        issuedAt: null,
      };
    }

    return this.findOAuthCredential(token, mcp, id);
  }

  /** Requires a live Hub grant and its local registration before recognizing or linking a client. */
  private async findOAuthCredential(token: string, mcp: EndpointTarget, id: string): Promise<ResolvedMcpCredential> {
    const { credentials, admission, oauth, hubSettings } = this.options;
    const context = { requestId: id, ...targetFields(mcp) };
    const user = await oauth.verifyAccessToken(token, mcpResourceUrl(mcp.hostname!), context);
    if (!user) {
      throw mcpAuthorizationErrors.credentialRequired(mcp.hostname);
    }

    const grant = await oauth.findSavedGrant(user, context);
    if (!grant) {
      throw mcpAuthorizationErrors.credentialRequired(mcp.hostname);
    }

    const { app } = grant;
    const isOwner = user.userId === (await hubSettings.find())?.ownerUserId;
    const known = await credentials.findClient(user.userId, user.clientId);
    if (known?.status === 'revoked') {
      throw credentialErrors.credentialAccessDenied();
    }

    requireCurrentClientLogin(known?.disconnectedAt ?? null, user.issuedAt, mcp.hostname);

    const { userId, clientId, issuedAt } = user;
    if (isOwner) {
      if (!known) {
        throw mcpAuthorizationErrors.credentialRequired(mcp.hostname);
      }

      return { credential: { ...known, clientId }, isOwner, listedId: null, issuedAt };
    }

    const listed = await this.resolveListedUser(grant, user, known, mcp.hostname, id);
    const input = {
      ...app,
      userId,
      clientId,
      userEmail: listed.email,
      requestedMcpId: 'label' in mcp ? null : mcp.id,
      listedUserId: listed.id,
    };
    const client = known ?? (await admission.listedClient(input, mcp, id));
    if (client.status === 'revoked') {
      throw credentialErrors.credentialAccessDenied();
    }

    requireCurrentClientLogin(client.disconnectedAt, issuedAt, mcp.hostname);
    const credential = { ...client, clientId };
    await admission.admitListed(credential, listed, mcp, id);

    return { credential, isOwner, listedId: listed.id, issuedAt };
  }

  /** Links by verified email only until the provider identity has a stable user link. */
  private async resolveListedUser(
    grant: McpGrant,
    token: VerifiedToken,
    known: CredentialMetadata | null,
    hostname: string | null,
    id: string,
  ): Promise<ListedUserIdentity> {
    const { users, logger, oauth } = this.options;
    const { userId } = token;
    const listed = await users.findLinked(userId);
    if (listed) {
      return listed;
    }

    const savedEmail = grant.profile.email.toLowerCase();
    const [candidate] = await users.unlinked(known?.status === 'active' ? userId : undefined, savedEmail);
    if (!candidate) {
      throw credentialErrors.credentialAccessDenied();
    }

    const profile = await oauth.profileForEntry(grant, token, candidate.createdAt, id);
    if (profile === 'refused') {
      throw mcpAuthorizationErrors.credentialRequired(hostname);
    }

    if (profile === 'unavailable') {
      throw mcpAuthorizationErrors.identityUnavailable();
    }

    if (!profile?.emailVerified || profile.email.toLowerCase() !== candidate.email) {
      throw credentialErrors.credentialAccessDenied();
    }

    const linked = await users.link(candidate.id, userId, profile.name, profile.pictureUrl);
    if (linked) {
      const { event, message } = mcpAuthorizationLogEvents.userLinked;
      logger.info({ event, requestId: id, userId: linked.id, userEmail: linked.email }, message);

      return linked;
    }

    const concurrent = await users.findLinked(userId);
    if (!concurrent) {
      throw credentialErrors.credentialAccessDenied();
    }

    return concurrent;
  }

  /** Reads API-key metadata and rejects keys without a valid future expiry. */
  private async findApiKey(key: string, mcp: EndpointTarget): Promise<CredentialMetadata> {
    const credential = await this.options.credentials.findKeyMetadata(hashApiKey(key));
    const expiresAt = Date.parse(credential?.expiresAt ?? '');
    if (!credential || credential.status === 'revoked' || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      throw mcpAuthorizationErrors.credentialRequired(mcp.hostname);
    }
    return credential;
  }
}

/** Applies the same live credential, account and disconnect checks at both kinds of address. */
function requireActiveAccess(
  { credential, listedId, issuedAt }: ResolvedMcpCredential,
  access: AccessIdentity | null,
  hostname: string | null,
): asserts access is AccessIdentity {
  if (credential.type === 'api_key' && (!access || access.status === 'revoked')) {
    throw mcpAuthorizationErrors.credentialRequired(hostname);
  }

  const changedAccount = listedId !== null && access?.listedId !== listedId;
  if (access?.status !== 'active' || changedAccount) {
    throw credentialErrors.credentialAccessDenied();
  }

  requireCurrentClientLogin(access.disconnectedAt, issuedAt, hostname);

  // A migrated client must not fall back to its saved grants when the listed identity cannot be linked.
  if (access.requiresLink) {
    throw credentialErrors.credentialAccessDenied();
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
