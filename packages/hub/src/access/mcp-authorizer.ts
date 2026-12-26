import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { HttpProblem } from '../http/problem.ts';
import type { CallAccess } from '../mcp-endpoint/mcp-endpoint.ts';
import type { McpUser, WorkOsConnection } from '../workos/workos-connection.ts';
import { hashApiKey, isApiKey } from './api-key.ts';
import type { AutoApproval } from './auto-approval.ts';
import { isSameApp } from './client-app.ts';
import type { Credential, CredentialRepository } from './credential-repository.ts';
import type { Mcp, McpRepository } from './mcp-repository.ts';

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
    const credential = await this.#findCredential(request, mcp);
    if (credential.status === 'pending') {
      throw new HttpProblem(
        403,
        'client_not_approved',
        `The owner of the Hub must approve this client first (${credential.id}).`,
      );
    }
    const access = credential.access.find(({ mcpId }) => mcpId === mcp.id);
    if (credential.status === 'revoked' || !access) {
      throw new HttpProblem(403, 'access_denied', 'This credential has no access to this MCP.');
    }
    const allowed = new Set(
      (await this.#options.mcps.listTools(mcp.id))
        .filter(({ id }) => access.toolIds.includes(id))
        .map(({ name }) => name),
    );
    return {
      relayId: mcp.relayId,
      mcp: mcp.name,
      credentialId: credential.id,
      credentialName: credential.name,
      clientId: credential.clientId,
      logInputs: mcp.logInputs,
      allows: (tool) => allowed.has(tool),
    };
  }

  async #findCredential({ headers, id }: FastifyRequest, mcp: Mcp): Promise<Credential> {
    const token = /^Bearer (\S+)$/i.exec(headers.authorization ?? '')?.[1];
    if (!token) {
      throw unauthenticated(mcp);
    }
    if (isApiKey(token)) {
      return this.#findApiKey(token, mcp);
    }
    const user = await this.#options.workos.verifyMcpToken(token, resourceUrl(mcp));
    if (!user) {
      throw unauthenticated(mcp);
    }
    const { credentials, autoApproval, logger } = this.#options;
    const known = (await credentials.findClient(user.userId, user.clientId)) ?? (await this.#recognizeApp(user, mcp));
    const client = known ?? (await this.#requestApproval(user, mcp));
    // The logs must show the registration that was used, not the first one of this app.
    const { clientId } = user;
    const credential = { ...(await autoApproval.admit({ ...client, clientId }, mcp, id)), clientId };
    if (!known && credential.status === 'pending') {
      const { id: credentialId, name: clientName, userEmail } = credential;
      logger.warn(
        { event: 'client_needs_approval', requestId: id, credentialId, clientId, clientName, userEmail, mcp: mcp.name },
        'A new client waits for approval',
      );
    }
    return credential;
  }

  async #findApiKey(key: string, mcp: Mcp): Promise<Credential> {
    const credential = await this.#options.credentials.findByKeyHash(hashApiKey(key));
    if (!credential || credential.status === 'revoked' || Date.parse(credential.expiresAt!) <= Date.now()) {
      throw unauthenticated(mcp);
    }
    return credential;
  }

  /** Some apps, such as Gemini, register again each time. The owner can let them keep their access (BE-46). */
  async #recognizeApp({ userId, clientId }: McpUser, mcp: Mcp): Promise<Credential | null> {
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

  async #requestApproval({ userId, clientId }: McpUser, mcp: Mcp): Promise<Credential> {
    const { credentials, workos } = this.#options;
    if ((await credentials.countPending()) >= MAX_PENDING_CLIENTS) {
      throw new HttpProblem(
        403,
        'too_many_pending_clients',
        'Too many clients wait for approval. The owner of the Hub must approve or remove some first.',
      );
    }
    const [app, { email: userEmail }] = await Promise.all([workos.findClientApp(clientId), workos.findUser(userId)]);
    const client = {
      name: app?.name ?? clientId,
      userId,
      userEmail,
      clientId,
      redirectUris: app?.redirectUris ?? [],
      requestedMcpId: mcp.id,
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
