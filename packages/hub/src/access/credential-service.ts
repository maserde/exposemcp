import type { Logger } from 'pino';
import { HttpProblem } from '../http/problem.ts';
import { createApiKey, hashApiKey } from './api-key.ts';
import { canRemember } from './client-app.ts';
import type {
  Credential,
  CredentialChange,
  CredentialRepository,
  CredentialType,
  McpAccess,
} from './credential-repository.ts';
import type { McpRepository } from './mcp-repository.ts';

/** Without `toolIds`, all current tools of the MCP are allowed (BE-21). There must be at least one (BE-59). */
export interface AccessInput {
  mcpId: string;
  includeFutureTools: boolean;
  toolIds?: string[] | undefined;
}

export interface CredentialServiceOptions {
  credentials: CredentialRepository;
  mcps: McpRepository;
  logger: Logger;
}

/** API keys and OAuth grants, and which tools each of them can use (BE-09, BE-19). */
export class CredentialService {
  readonly #options: CredentialServiceOptions;

  constructor(options: CredentialServiceOptions) {
    this.#options = options;
  }

  list(type: CredentialType): Promise<Credential[]> {
    return this.#options.credentials.list(type);
  }

  async get(type: CredentialType, id: string): Promise<Credential> {
    const credential = await this.#options.credentials.findById(id);
    if (credential?.type !== type) {
      throw notFound(id);
    }
    return credential;
  }

  /** Returns the key itself only here. Later, only its hash exists. */
  async createApiKey({
    name,
    expiresAt,
    access,
  }: {
    name: string;
    expiresAt: string;
    access: AccessInput[];
  }): Promise<Credential & { key: string }> {
    if (Date.parse(expiresAt) <= Date.now()) {
      throw invalid('expiresAt', 'Must be in the future.');
    }
    const key = createApiKey();
    const credential = await this.#options.credentials.createApiKey({
      name,
      keyHash: hashApiKey(key),
      keyHint: key.slice(-4),
      expiresAt,
      access: await this.#resolveAccess(access),
    });
    this.#log('api_key_created', credential);
    return { ...credential, key };
  }

  async update(
    type: CredentialType,
    id: string,
    { access, ...change }: Omit<CredentialChange, 'access'> & { access?: AccessInput[] | undefined },
  ): Promise<Credential> {
    const current = await this.get(type, id);
    // A revoked API key may have leaked, so it can never become active again.
    if (type === 'api_key' && current.status === 'revoked' && change.status === 'active') {
      throw new HttpProblem(409, 'api_key_revoked', 'A revoked API key cannot be used again. Create a new one.');
    }
    if (change.rememberApp && !canRemember(current.redirectUris)) {
      throw invalid('rememberApp', 'Works only for apps whose redirect addresses are all public https:// addresses.');
    }
    const updated = await this.#options.credentials.update(id, {
      ...change,
      access: access && (await this.#resolveAccess(access)),
    });
    if (!updated) {
      throw notFound(id);
    }
    this.#log('credential_changed', updated);
    return updated;
  }

  async delete(type: CredentialType, id: string): Promise<void> {
    const credential = await this.get(type, id);
    await this.#options.credentials.delete(id);
    this.#log('credential_deleted', credential);
  }

  #log(event: string, { id, type, name, status, clientId, access }: Credential): void {
    const mcpIds = access.map(({ mcpId }) => mcpId);
    this.#options.logger.info(
      { event, credentialId: id, type, name, status, clientId, mcpIds },
      'Changed a credential',
    );
  }

  async #resolveAccess(access: AccessInput[]): Promise<McpAccess[]> {
    if (new Set(access.map(({ mcpId }) => mcpId)).size < access.length) {
      throw invalid('access', 'Contains the same MCP more than once.');
    }
    return Promise.all(
      access.map(async ({ mcpId, includeFutureTools, toolIds }) => {
        const mcp = await this.#options.mcps.findById(mcpId);
        if (!mcp) {
          throw invalid('access', `There is no MCP with the ID "${mcpId}".`);
        }
        const known = (await this.#options.mcps.listTools(mcpId)).map(({ id }) => id);
        const unknown = toolIds?.find((id) => !known.includes(id));
        if (unknown) {
          throw invalid('access', `The MCP has no tool with the ID "${unknown}".`);
        }
        if (!toolIds && known.length === 0 && !includeFutureTools) {
          throw invalid(
            'access',
            `The MCP "${mcp.name}" has no known tools yet. Wait until it is online, or also allow future tools.`,
          );
        }
        return { mcpId, includeFutureTools, toolIds: [...new Set(toolIds ?? known)] };
      }),
    );
  }
}

function invalid(field: string, message: string): HttpProblem {
  return new HttpProblem(422, 'validation_failed', 'One or more fields are not valid.', {
    errors: [{ field, message }],
  });
}

function notFound(id: string): HttpProblem {
  return new HttpProblem(404, 'credential_not_found', `There is no credential with the ID "${id}".`);
}
