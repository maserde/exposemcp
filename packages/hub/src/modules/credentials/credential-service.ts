import type { Database } from '@exposemcp/hub/db/database.ts';
import type { ManagementActor } from '@exposemcp/hub/http/management-actor.ts';
import { type AccessInput, resolveAccess } from '@exposemcp/hub/modules/access-grants/access-grants.ts';
import { accessGrantErrors } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import type { LogEvent } from '@exposemcp/shared';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import { createApiKey, hashApiKey } from './api-key.ts';
import { canRemember } from './client-app.ts';
import type { Credential, CredentialChange, CredentialRepository, CredentialType } from './credential-repository.ts';
import { credentialLogEvents } from './credentials-constants.ts';
import { credentialErrors } from './credentials-errors.ts';

interface CreateApiKeyInput {
  name: string;
  expiresAt: string;
  access?: AccessInput[] | undefined;
  accessGroupIds?: string[] | undefined;
}

export interface CreatedCredential extends Credential {
  key: string;
}

interface UpdateCredentialInput extends Omit<CredentialChange, 'access'> {
  access?: AccessInput[] | undefined;
}

export interface CredentialServiceOptions {
  credentials: CredentialRepository;
  db: Kysely<Database>;
  logger: Logger;
  hubSettings: HubSettingsStore;
}

/** API keys and clients, and which tools each of them can use (BE-09, BE-19). */
export class CredentialService {
  private readonly options: CredentialServiceOptions;

  constructor(options: CredentialServiceOptions) {
    this.options = options;
  }

  /** Returns API keys or clients, using the owner identity to resolve client access. */
  async list(type: CredentialType): Promise<Credential[]> {
    return this.options.credentials.list(type, type === 'oauth_grant' ? await this.ownerId() : null);
  }

  /** Returns the credential only if its type matches the requested collection. */
  async get(type: CredentialType, id: string): Promise<Credential> {
    const credential = await this.options.credentials.findById(
      id,
      type === 'oauth_grant' ? await this.ownerId() : null,
    );
    if (credential?.type !== type) {
      throw credentialErrors.credentialNotFound(id);
    }
    return credential;
  }

  /** Returns the key itself only here. Later, only its hash exists. */
  async createApiKey(
    { name, expiresAt, access = [], accessGroupIds = [] }: CreateApiKeyInput,
    actor: ManagementActor,
  ): Promise<CreatedCredential> {
    if (Date.parse(expiresAt) <= Date.now()) {
      throw credentialErrors.expirationMustBeFuture();
    }
    if (!access.length && !accessGroupIds.length) {
      throw accessGrantErrors.accessRequired();
    }
    const key = createApiKey();
    const credential = await this.options.credentials.createApiKey(
      {
        name,
        keyHash: hashApiKey(key),
        keyHint: key.slice(-4),
        expiresAt,
        access: await resolveAccess(this.options.db, access),
        accessGroupIds,
      },
      actor,
    );
    this.log(credentialLogEvents.apiKeyCreated, credential);
    return { ...credential, key };
  }

  /** Updates a credential without letting revoked API keys reactivate or listed-user clients override access. */
  async update(
    type: CredentialType,
    id: string,
    { access, ...change }: UpdateCredentialInput,
    actor: ManagementActor,
  ): Promise<Credential> {
    const current = await this.get(type, id);
    const ownerId = type === 'oauth_grant' ? await this.ownerId() : null;
    checkOwnerClient(current, ownerId, actor);
    if (type === 'oauth_grant' && current.listedUserId !== null && access !== undefined) {
      throw credentialErrors.clientFollowsUser();
    }
    // A revoked API key may have leaked, so it can never become active again.
    if (type === 'api_key' && current.status === 'revoked' && change.status === 'active') {
      throw credentialErrors.apiKeyRevoked();
    }
    if (change.rememberApp && !canRemember(current.redirectUris)) {
      throw credentialErrors.cannotRememberApp();
    }
    const updated = await this.options.credentials.update(
      id,
      {
        ...change,
        access: access && (await resolveAccess(this.options.db, access)),
      },
      actor,
      ownerId,
    );
    if (!updated) {
      throw credentialErrors.credentialNotFound(id);
    }
    this.log(credentialLogEvents.credentialChanged, updated);
    return updated;
  }

  /** Removes a credential and its saved access without cancelling tool calls already in flight. */
  async delete(type: CredentialType, id: string, actor: ManagementActor): Promise<void> {
    const credential = await this.get(type, id);
    checkOwnerClient(credential, type === 'oauth_grant' ? await this.ownerId() : null, actor);
    await this.options.credentials.delete(id);
    this.log(credentialLogEvents.credentialDeleted, credential);
  }

  /** Owner apps do not follow list entries, including after a setup change. */
  private async ownerId(): Promise<string | null> {
    return (await this.options.hubSettings.find())?.ownerUserId ?? null;
  }

  /** Logs credential changes using non-secret metadata and the affected MCP IDs. */
  private log(logEvent: LogEvent, { id, type, name, status, clientId, access }: Credential): void {
    const mcpIds = access.map(({ mcpId }) => mcpId);
    this.options.logger.info(
      { event: logEvent.event, credentialId: id, type, name, status, clientId, mcpIds },
      logEvent.message,
    );
  }
}

/** Refuses changes to a client whose immutable WorkOS identity is the Hub owner's. */
function checkOwnerClient(credential: Credential, ownerId: string | null, actor: ManagementActor): void {
  if (!actor.unlimited && ownerId !== null && credential.userId === ownerId) {
    throw credentialErrors.ownerClient();
  }
}
