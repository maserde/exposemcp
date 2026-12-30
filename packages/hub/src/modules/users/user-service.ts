import type { Database } from '@exposemcp/hub/db/database.ts';
import type { ManagementActor } from '@exposemcp/hub/http/management-actor.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import type { LoginProvider } from '@exposemcp/hub/integrations/login-provider.ts';
import type { McpAccess } from '@exposemcp/hub/modules/access-grants/access-grant-repository.ts';
import { type AccessInput, resolveAccess } from '@exposemcp/hub/modules/access-grants/access-grants.ts';
import { accessGrantErrors } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';
import type { RoleService } from '@exposemcp/hub/modules/roles/role-service.ts';
import { roleLogEvents } from '@exposemcp/hub/modules/roles/roles-constants.ts';
import { roleErrors } from '@exposemcp/hub/modules/roles/roles-errors.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import type { LogEvent } from '@exposemcp/shared';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { CreatedUser, EffectiveUserTool, User, UserRepository } from './user-repository.ts';
import type { InvitationDelivery } from './user-schemas.ts';
import { userLogEvents } from './users-constants.ts';
import { userErrors } from './users-errors.ts';

interface ResolvedUserAccess {
  mcpToolGroupIds: string[] | undefined;
  expectedMcpToolGroupIds: string[] | undefined;
  access: McpAccess[] | undefined;
}

interface CreateUserInput extends UserInput {
  email: string;
}

export interface UserServiceOptions {
  users: UserRepository;
  roles: RoleService;
  db: Kysely<Database>;
  hubSettings: HubSettingsStore;
  loginProvider: Pick<LoginProvider, 'invite'>;
  logger: Logger;
}

type InvitationResult = InvitationDelivery | { status: 'failed'; reason: string };

interface CreatedUserWithInvitation extends CreatedUser {
  invitation: InvitationResult;
}

interface UserInput {
  mcpIds?: string[] | undefined;
  access?: AccessInput[] | undefined;
  mcpToolGroupIds?: string[] | undefined;
  expectedMcpToolGroupIds?: string[] | undefined;
}

/** The people on the users list, whose clients connect with the access of the person (BE-60, BE-103). */
export class UserService {
  private readonly options: UserServiceOptions;

  constructor(options: UserServiceOptions) {
    this.options = options;
  }

  /** Returns listed users with their direct MCPs and MCP tool group memberships. */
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

  /** Saves a listed user before asking the login provider to send their invitation. */
  async create(
    { email, ...input }: CreateUserInput,
    requestId: string,
    actor: ManagementActor,
  ): Promise<CreatedUserWithInvitation> {
    // Removing a person blocks all their clients, and this must never happen to the owner by accident.
    const settings = await this.options.hubSettings.find();
    if (email === settings?.ownerEmail) {
      throw userErrors.ownerCannotBeListed();
    }

    const change = await this.resolve(input);
    if (!change.access?.length && !change.mcpToolGroupIds?.length) {
      throw accessGrantErrors.accessRequired();
    }

    const user = await this.options.users.create(email, change, settings?.ownerUserId ?? null, actor);
    if (!user) {
      throw userErrors.alreadyExists(email);
    }

    this.log(userLogEvents.userCreated, user, requestId);

    let invitation: InvitationResult;
    try {
      invitation = await this.sendInvitation(email, requestId);
    } catch (error) {
      if (!(error instanceof HttpProblem)) {
        throw error;
      }

      invitation = { status: 'failed', reason: error.message };
    }

    return { ...user, invitation };
  }

  /** Sends another invitation only to a listed user who has not yet linked an account. */
  async invite(id: string, actor: ManagementActor, requestId: string): Promise<InvitationDelivery> {
    const user = await this.options.users.findInvitationRecipient(id, (db, roleId) =>
      this.options.roles.checkUserRoles(db, actor, roleId),
    );
    if (!user) {
      throw userErrors.userNotFound(id);
    }

    if (user.loginUserId !== null) {
      throw userErrors.invitationNotNeeded();
    }

    return this.sendInvitation(user.email, requestId);
  }

  /** Returns a public link only when the provider did not send mail. */
  private async sendInvitation(email: string, requestId: string): Promise<InvitationDelivery> {
    const settings = await this.options.hubSettings.find();
    if (!settings) {
      throw setupNeededErrors.hubNotSetUp();
    }

    const loginUrl = `${settings.publicUrl}/auth/login`;
    const status = await this.options.loginProvider.invite(email, requestId, loginUrl);

    if (status === 'link_only') {
      return { status, loginUrl };
    }

    return { status: 'sent', reason: null };
  }

  /** Updates a listed user's grants or group memberships, changing the access their client apps inherit. */
  async update(id: string, input: UserInput, actor: ManagementActor, requestId: string): Promise<User> {
    const user = await this.options.users.update(
      id,
      await this.resolve(input),
      (db, roleId) => this.options.roles.checkUserRoles(db, actor, roleId),
      actor,
    );
    if (!user) {
      throw userErrors.userNotFound(id);
    }
    this.log(userLogEvents.userChanged, user, requestId);
    return user;
  }

  /** Removes a listed user and revokes all existing client credentials associated with them in the same transaction. */
  async delete(id: string, actor: ManagementActor, requestId: string): Promise<void> {
    const user = await this.get(id);
    const credentialIds = await this.options.users.delete(
      id,
      (await this.options.hubSettings.find())?.ownerUserId ?? null,
      (db, roleId) => this.options.roles.checkUserRoles(db, actor, roleId),
    );
    if (!credentialIds) {
      throw userErrors.userNotFound(id);
    }
    this.options.logger.warn(
      { event: userLogEvents.userRemoved.event, requestId, userEmail: user.email, credentialIds },
      userLogEvents.userRemoved.message,
    );
  }

  /** Changes a user's assignment after checking delegation against both locked roles. */
  async assignRole(id: string, roleId: string | null, actor: ManagementActor, requestId: string): Promise<User> {
    if (!actor.unlimited && actor.listedUserId === id) {
      throw roleErrors.ownRoleChange();
    }
    const user = await this.options.users.assignRole(id, roleId, (db, currentRoleId) =>
      this.options.roles.checkUserRoles(db, actor, currentRoleId, roleId),
    );
    if (!user) {
      throw userErrors.userNotFound(id);
    }
    const { event, message } = roleLogEvents.assigned;
    this.options.logger.info({ event, requestId, userId: id, roleId }, message);
    return user;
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
    mcpToolGroupIds,
    expectedMcpToolGroupIds,
  }: UserInput): Promise<ResolvedUserAccess> {
    if (mcpIds !== undefined && access !== undefined) {
      throw userErrors.conflictingAccessOptions();
    }
    const input =
      mcpIds === undefined ? access : [...new Set(mcpIds)].map((mcpId) => ({ mcpId, includeFutureTools: false }));
    return {
      mcpToolGroupIds,
      expectedMcpToolGroupIds,
      access: input && (await resolveAccess(this.options.db, input, mcpIds === undefined ? 'access' : 'mcpIds')),
    };
  }

  /** Logs which listed user changed and the resulting MCP and MCP tool group IDs. */
  private log(logEvent: LogEvent, { email, mcpIds, mcpToolGroupIds }: User, requestId?: string): void {
    this.options.logger.warn(
      { event: logEvent.event, requestId, userEmail: email, mcpIds, mcpToolGroupIds },
      logEvent.message,
    );
  }
}
