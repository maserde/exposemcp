import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { HttpProblem } from '../http/problem.ts';
import type { CallAccess } from '../mcp-endpoint/mcp-endpoint.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import type { McpUser, WorkOsConnection } from '../workos/workos-connection.ts';
import { hashApiKey, isApiKey } from './api-key.ts';
import type { AutoApproval } from './auto-approval.ts';
import { isSameApp } from './client-app.ts';
import type { CredentialMetadata, CredentialRepository } from './credential-repository.ts';
import type { Mcp, McpRepository } from './mcp-repository.ts';
import type { UserRepository } from './user-repository.ts';

/** Limits how many unknown clients can wait for approval, so nobody can fill the database. */
const MAX_PENDING_CLIENTS = 100;
/** `offline_access` gives the client a refresh token, so its login does not end with the first token. */
export const OAUTH_SCOPES = ['openid', 'profile', 'email', 'offline_access'];
export const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';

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
  readonly #options: McpAuthorizerOptions;

  constructor(options: McpAuthorizerOptions) {
    this.#options = options;
  }

  /** Every exposed MCP has its own hostname (BE-39). A hidden MCP looks the same as one that does not exist. */
  async findMcp({ hostname }: FastifyRequest): Promise<Mcp> {
    const mcp = await this.#options.mcps.findByHostname(hostname.toLowerCase());
    if (!mcp?.exposed) {
      throw new HttpProblem(404, 'not_found', 'This address does not exist.');
    }
    return mcp;
  }

  async authorize(request: FastifyRequest): Promise<CallAccess> {
    const mcp = await this.findMcp(request);
    const { credential, isOwner, listedId, isNew } = await this.#findCredential(request, mcp);
    const { credentials, autoApproval } = this.#options;
    let access = await credentials.callAccess(credential.id, mcp.id, isOwner);
    if (isOwner && access && access.status !== 'revoked' && (access.status === 'pending' || !access.configured)) {
      if (await autoApproval.admitOwner(credential, mcp, request.id)) {
        access = await credentials.callAccess(credential.id, mcp.id, isOwner);
      }
    }
    if (credential.type === 'api_key' && (!access || access.status === 'revoked')) {
      throw unauthenticated(mcp);
    }
    if (!access || access.status === 'revoked' || (listedId !== null && access.listedId !== listedId)) {
      throw denied();
    }
    if (access.status === 'pending') {
      if (isNew) {
        const { id: credentialId, name: clientName, userEmail, clientId } = credential;
        this.#options.logger.warn(
          {
            event: 'client_needs_approval',
            requestId: request.id,
            credentialId,
            clientId,
            clientName,
            userEmail,
            mcp: mcp.name,
          },
          'A new client waits for approval',
        );
      }
      if (access.listedId !== null) {
        throw denied();
      }
      throw new HttpProblem(
        403,
        'client_not_approved',
        `The owner of the Hub must approve this client first (${credential.id}).`,
      );
    }
    // A migrated client must not fall back to its saved grants when the listed identity cannot be linked.
    if (access.requiresLink || (access.listedId === null ? !access.configured : !access.names.length)) {
      throw denied();
    }
    const now = Date.now();
    const cutoff = new Date(now - 5 * 60_000).toISOString();
    if (credential.lastUsedAt === null || credential.lastUsedAt <= cutoff) {
      try {
        await credentials.markUsed(credential.id, new Date(now).toISOString(), cutoff);
      } catch (error) {
        this.#options.logger.error(
          { event: 'credential_last_used_failed', requestId: request.id, credentialId: credential.id, error },
          'Could not save when the credential was last used',
        );
      }
    }
    const allowed = new Set(access.names);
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
      allows: (tool) => allowed.has(tool),
    };
  }

  async #findCredential({ headers, id }: FastifyRequest, mcp: Mcp) {
    const token = /^Bearer (\S+)$/i.exec(headers.authorization ?? '')?.[1];
    if (!token) {
      throw unauthenticated(mcp);
    }
    if (isApiKey(token)) {
      return { credential: await this.#findApiKey(token, mcp), isOwner: false, listedId: null, isNew: false };
    }
    const user = await this.#options.workos.verifyMcpToken(token, resourceUrl(mcp));
    if (!user) {
      throw unauthenticated(mcp);
    }
    const { credentials, autoApproval, logger, users, workos, hubSettings } = this.#options;
    const settings = await hubSettings.find();
    const isOwner = user.userId === settings?.ownerUserId;
    const known = (await credentials.findClient(user.userId, user.clientId)) ?? (await this.#recognizeApp(user, mcp));
    if (known?.status === 'revoked') {
      throw denied();
    }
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
          { event: 'user_linked', requestId: id, userId: linked.id, userEmail: linked.email },
          'Linked a listed user',
        );
      }
      listed = linked ?? (await users.findLinked(user.userId));
      if (!listed) {
        throw denied();
      }
    }
    const client =
      known ?? (await this.#requestApproval(user, mcp, listed?.email ?? profile?.email ?? null, listed?.id));
    const credential = { ...client, clientId: user.clientId };
    if (listed) {
      await autoApproval.admitListed(credential, listed, mcp, id);
    }
    return { credential, isOwner, listedId: listed?.id ?? null, isNew: known === null };
  }

  async #findApiKey(key: string, mcp: Mcp): Promise<CredentialMetadata> {
    const credential = await this.#options.credentials.findByKeyHash(hashApiKey(key));
    if (!credential || credential.status === 'revoked' || Date.parse(credential.expiresAt!) <= Date.now()) {
      throw unauthenticated(mcp);
    }
    return credential;
  }

  /** Some apps, such as Gemini, register again each time. The owner can let them keep their access (BE-46). */
  async #recognizeApp({ userId, clientId }: McpUser, mcp: Mcp): Promise<CredentialMetadata | null> {
    const { credentials, workos, logger } = this.#options;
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
      { event: 'client_recognized', credentialId: client.id, clientId, clientName: client.name, mcp: mcp.name },
      'A known client app registered again',
    );
    return client;
  }

  /** Registers an app once; listed users do not use the manual waiting-list quota. */
  async #requestApproval(
    { userId, clientId }: McpUser,
    mcp: Mcp,
    userEmail: string | null,
    listedUserId?: string,
  ): Promise<CredentialMetadata> {
    const { credentials, workos } = this.#options;
    if (listedUserId === undefined && (await credentials.countPending()) >= MAX_PENDING_CLIENTS) {
      throw new HttpProblem(
        403,
        'too_many_pending_clients',
        'Too many clients wait for approval. The owner of the Hub must approve or remove some first.',
      );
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

/** The address of an MCP. It is also the audience of its tokens, so a token for one MCP does not work for another. */
export function resourceUrl({ hostname }: Mcp): string {
  return `https://${hostname}/mcp`;
}

/** Tells the client where to log in (RFC 9728). */
function unauthenticated({ hostname }: Mcp): HttpProblem {
  const challenge = `Bearer error="invalid_token", error_description="Login needed", resource_metadata="https://${hostname}${RESOURCE_METADATA_PATH}/mcp", scope="${OAUTH_SCOPES.join(' ')}"`;
  return new HttpProblem(401, 'unauthenticated', 'A valid credential is needed.', {
    headers: { 'www-authenticate': challenge },
  });
}

/** Reports an access failure without revealing the source of the grants. */
function denied(): HttpProblem {
  return new HttpProblem(403, 'access_denied', 'This credential has no access to this MCP.');
}
