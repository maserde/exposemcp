import type { LogEvent } from '@exposemcp/shared';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../db/database.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import { accessLogEvents } from './access-constants.ts';
import { mcpAccessErrors, userErrors } from './access-errors.ts';
import { type AccessInput, type McpAccess, resolveAccess } from './mcp-access.ts';
import type { CreatedUser, EffectiveUserTool, User, UserRepository } from './user-repository.ts';

interface ResolvedUserAccess {
  accessGroupIds: string[] | undefined;
  expectedAccessGroupIds: string[] | undefined;
  access: McpAccess[] | undefined;
}

interface CreateUserInput extends UserInput {
  email: string;
}

export interface UserServiceOptions {
  users: UserRepository;
  db: Kysely<Database>;
  hubSettings: HubSettingsStore;
  logger: Logger;
}

interface UserInput {
  mcpIds?: string[] | undefined;
  access?: AccessInput[] | undefined;
  accessGroupIds?: string[] | undefined;
  expectedAccessGroupIds?: string[] | undefined;
}

/** The people whose clients get access without waiting, and to which MCPs (BE-60). */
export class UserService {
  private readonly options: UserServiceOptions;

  constructor(options: UserServiceOptions) {
    this.options = options;
  }

  /** Returns listed users with their direct MCPs and access group memberships. */
  list(): Promise<User[]> {
    return this.options.users.list();
  }

  /** Returns the listed user or throws when the ID is unknown. */
  async get(id: string): Promise<User> {
    const user = await this.options.users.findById(id);
    if (!user) {
      throw userErrors.userNotFound(id);
    }
    return user;
  }

  /** Creates a listed user with direct access or an access group, rejecting the owner's email. */
  async create({ email, ...input }: CreateUserInput): Promise<CreatedUser> {
    // Removing a person blocks all their clients, and this must never happen to the owner by accident.
    const settings = await this.options.hubSettings.find();
    if (email === settings?.ownerEmail) {
      throw mcpAccessErrors.ownerCannotBeListed();
    }
    const change = await this.resolve(input);
    if (!change.access?.length && !change.accessGroupIds?.length) {
      throw mcpAccessErrors.accessRequired();
    }
    const user = await this.options.users.create(email, change, settings?.ownerUserId ?? null);
    if (!user) {
      throw userErrors.alreadyExists(email);
    }
    this.log(accessLogEvents.userCreated, user);
    return user;
  }

  /** Updates a listed user's grants or group memberships, changing the access their client apps inherit. */
  async update(id: string, input: UserInput): Promise<User> {
    const user = await this.options.users.update(id, await this.resolve(input));
    if (!user) {
      throw userErrors.userNotFound(id);
    }
    this.log(accessLogEvents.userChanged, user);
    return user;
  }

  /** Removes a listed user and revokes all existing client credentials associated with them in the same transaction. */
  async delete(id: string): Promise<void> {
    const user = await this.get(id);
    const credentialIds = await this.options.users.delete(
      id,
      (await this.options.hubSettings.find())?.ownerUserId ?? null,
    );
    if (!credentialIds) {
      throw userErrors.userNotFound(id);
    }
    this.options.logger.warn(
      { event: accessLogEvents.userRemoved.event, userEmail: user.email, credentialIds },
      accessLogEvents.userRemoved.message,
    );
  }

  /** Returns effective tools and their grant sources for a listed person. */
  async tools(id: string): Promise<EffectiveUserTool[]> {
    await this.get(id);
    return this.options.users.tools(id);
  }

  /** Translates the released MCP shorthand into direct snapshot access. */
  private async resolve({
    mcpIds,
    access,
    accessGroupIds,
    expectedAccessGroupIds,
  }: UserInput): Promise<ResolvedUserAccess> {
    if (mcpIds !== undefined && access !== undefined) {
      throw mcpAccessErrors.conflictingAccessOptions();
    }
    const input =
      mcpIds === undefined ? access : [...new Set(mcpIds)].map((mcpId) => ({ mcpId, includeFutureTools: false }));
    return {
      accessGroupIds,
      expectedAccessGroupIds,
      access: input && (await resolveAccess(this.options.db, input, mcpIds === undefined ? 'access' : 'mcpIds')),
    };
  }

  /** Logs which listed user changed and the resulting MCP and access group IDs. */
  private log(logEvent: LogEvent, { email, mcpIds, accessGroupIds }: User): void {
    this.options.logger.warn({ event: logEvent.event, userEmail: email, mcpIds, accessGroupIds }, logEvent.message);
  }
}
