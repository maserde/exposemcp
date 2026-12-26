import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../db/database.ts';
import { HttpProblem } from '../http/problem.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import { createApiKey, hashApiKey } from './api-key.ts';
import { canRemember } from './client-app.ts';
import type { Credential, CredentialChange, CredentialRepository, CredentialType } from './credential-repository.ts';
import { type AccessInput, invalidAccess as invalid, resolveAccess } from './mcp-access.ts';

export interface CredentialServiceOptions {
  credentials: CredentialRepository;
  db: Kysely<Database>;
  logger: Logger;
  hubSettings: HubSettingsStore;
}

/** API keys and clients, and which tools each of them can use (BE-09, BE-19). */
export class CredentialService {
  readonly #options: CredentialServiceOptions;

  constructor(options: CredentialServiceOptions) {
    this.#options = options;
  }

  async list(type: CredentialType): Promise<Credential[]> {
    return this.#options.credentials.list(type, type === 'oauth_grant' ? await this.#ownerId() : null);
  }

  async get(type: CredentialType, id: string): Promise<Credential> {
    const credential = await this.#options.credentials.findById(
      id,
      type === 'oauth_grant' ? await this.#ownerId() : null,
    );
    if (credential?.type !== type) {
      throw notFound(id);
    }
    return credential;
  }

  /** Returns the key itself only here. Later, only its hash exists. */
  async createApiKey({
    name,
    expiresAt,
    access = [],
    accessGroupIds = [],
  }: {
    name: string;
    expiresAt: string;
    access?: AccessInput[] | undefined;
    accessGroupIds?: string[] | undefined;
  }): Promise<Credential & { key: string }> {
    if (Date.parse(expiresAt) <= Date.now()) {
      throw invalid('expiresAt', 'Must be in the future.');
    }
    if (!access.length && !accessGroupIds.length) {
      throw invalid('access', 'Choose at least one MCP or access group.');
    }
    const key = createApiKey();
    const credential = await this.#options.credentials.createApiKey({
      name,
      keyHash: hashApiKey(key),
      keyHint: key.slice(-4),
      expiresAt,
      access: await resolveAccess(this.#options.db, access),
      accessGroupIds,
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
    if (type === 'oauth_grant' && current.listedUserId !== null && access !== undefined) {
      throw new HttpProblem(409, 'client_follows_user', 'Change the access of the listed user instead.');
    }
    // A revoked API key may have leaked, so it can never become active again.
    if (type === 'api_key' && current.status === 'revoked' && change.status === 'active') {
      throw new HttpProblem(409, 'api_key_revoked', 'A revoked API key cannot be used again. Create a new one.');
    }
    if (change.rememberApp && !canRemember(current.redirectUris)) {
      throw invalid('rememberApp', 'Works only for apps whose redirect addresses are all public https:// addresses.');
    }
    const updated = await this.#options.credentials.update(
      id,
      {
        ...change,
        access: access && (await resolveAccess(this.#options.db, access)),
      },
      type === 'oauth_grant' ? await this.#ownerId() : null,
    );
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

  /** Owner apps do not follow list entries, including after a setup change. */
  async #ownerId(): Promise<string | null> {
    return (await this.#options.hubSettings.find())?.ownerUserId ?? null;
  }

  #log(event: string, { id, type, name, status, clientId, access }: Credential): void {
    const mcpIds = access.map(({ mcpId }) => mcpId);
    this.#options.logger.info(
      { event, credentialId: id, type, name, status, clientId, mcpIds },
      'Changed a credential',
    );
  }
}

function notFound(id: string): HttpProblem {
  return new HttpProblem(404, 'credential_not_found', `There is no credential with the ID "${id}".`);
}
