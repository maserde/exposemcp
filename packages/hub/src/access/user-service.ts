import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../db/database.ts';
import { HttpProblem } from '../http/problem.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import { type AccessInput, invalidAccess, resolveAccess } from './mcp-access.ts';
import type { User, UserRepository } from './user-repository.ts';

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
}

/** The people whose clients get access without waiting, and to which MCPs (BE-60). */
export class UserService {
  readonly #options: UserServiceOptions;

  constructor(options: UserServiceOptions) {
    this.#options = options;
  }

  list(): Promise<User[]> {
    return this.#options.users.list();
  }

  async get(id: string): Promise<User> {
    const user = await this.#options.users.findById(id);
    if (!user) {
      throw notFound(id);
    }
    return user;
  }

  async create({ email, ...input }: UserInput & { email: string }) {
    // Removing a person blocks all their clients, and this must never happen to the owner by accident.
    const settings = await this.#options.hubSettings.find();
    if (email === settings?.ownerEmail) {
      throw invalidAccess('email', 'This is the owner. Use the auto-approval of the owner instead.');
    }
    const change = await this.#resolve(input);
    if (!change.access?.length && !change.accessGroupIds?.length) {
      throw invalidAccess('access', 'Choose at least one MCP or access group.');
    }
    const user = await this.#options.users.create(email, change, settings?.ownerUserId ?? null);
    if (!user) {
      throw new HttpProblem(409, 'user_exists', `"${email}" is already on the list.`);
    }
    this.#log('user_created', user);
    return user;
  }

  async update(id: string, input: UserInput): Promise<User> {
    const user = await this.#options.users.update(id, await this.#resolve(input));
    if (!user) {
      throw notFound(id);
    }
    this.#log('user_changed', user);
    return user;
  }

  async delete(id: string): Promise<void> {
    const user = await this.get(id);
    const credentialIds = await this.#options.users.delete(
      id,
      (await this.#options.hubSettings.find())?.ownerUserId ?? null,
    );
    if (!credentialIds) {
      throw notFound(id);
    }
    this.#options.logger.warn(
      { event: 'user_removed', userEmail: user.email, credentialIds },
      'Removed a user and blocked all their clients',
    );
  }

  /** Returns effective tools and their grant sources for a listed person. */
  async tools(id: string) {
    await this.get(id);
    return this.#options.users.tools(id);
  }

  /** Translates the released MCP shorthand into direct snapshot access. */
  async #resolve({ mcpIds, access, accessGroupIds }: UserInput) {
    if (mcpIds !== undefined && access !== undefined) {
      throw invalidAccess('access', 'Use either mcpIds or access, not both.');
    }
    const input =
      mcpIds === undefined ? access : [...new Set(mcpIds)].map((mcpId) => ({ mcpId, includeFutureTools: false }));
    return {
      accessGroupIds,
      access: input && (await resolveAccess(this.#options.db, input, mcpIds === undefined ? 'access' : 'mcpIds')),
    };
  }

  #log(event: string, { email, mcpIds, accessGroupIds }: User): void {
    this.#options.logger.warn(
      { event, userEmail: email, mcpIds, accessGroupIds },
      'Changed a listed user and their access',
    );
  }
}

function notFound(id: string): HttpProblem {
  return new HttpProblem(404, 'user_not_found', `There is no user with the ID "${id}".`);
}
