import type { Logger } from 'pino';
import { HttpProblem } from '../http/problem.ts';
import type { HubSettingsStore } from '../settings/hub-settings.ts';
import type { McpRepository } from './mcp-repository.ts';
import type { User, UserRepository } from './user-repository.ts';

export interface UserServiceOptions {
  users: UserRepository;
  mcps: McpRepository;
  hubSettings: HubSettingsStore;
  logger: Logger;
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

  async create({ email, mcpIds }: { email: string; mcpIds: string[] }): Promise<User> {
    // Removing a person blocks all their clients, and this must never happen to the owner by accident.
    if (email === (await this.#options.hubSettings.find())?.ownerEmail) {
      throw invalid('email', 'This is the owner. Use the auto-approval of the owner instead.');
    }
    await this.#checkMcps(mcpIds);
    const user = await this.#options.users.create(email, mcpIds);
    if (!user) {
      throw new HttpProblem(409, 'user_exists', `"${email}" is already on the list.`);
    }
    this.#log('user_created', user);
    return user;
  }

  async update(id: string, { mcpIds }: { mcpIds: string[] }): Promise<User> {
    await this.#checkMcps(mcpIds);
    const user = await this.#options.users.update(id, mcpIds);
    if (!user) {
      throw notFound(id);
    }
    this.#log('user_changed', user);
    return user;
  }

  async delete(id: string): Promise<void> {
    const user = await this.get(id);
    const credentialIds = await this.#options.users.delete(id);
    if (!credentialIds) {
      throw notFound(id);
    }
    this.#options.logger.warn(
      { event: 'user_removed', userEmail: user.email, credentialIds },
      'Removed a user and blocked all their clients',
    );
  }

  async #checkMcps(mcpIds: string[]): Promise<void> {
    for (const id of mcpIds) {
      if (!(await this.#options.mcps.findById(id))) {
        throw invalid('mcpIds', `There is no MCP with the ID "${id}".`);
      }
    }
  }

  #log(event: string, { email, mcpIds }: User): void {
    this.#options.logger.warn(
      { event, userEmail: email, mcpIds },
      'New clients of this user get access without waiting',
    );
  }
}

function invalid(field: string, message: string): HttpProblem {
  return new HttpProblem(422, 'validation_failed', 'One or more fields are not valid.', {
    errors: [{ field, message }],
  });
}

function notFound(id: string): HttpProblem {
  return new HttpProblem(404, 'user_not_found', `There is no user with the ID "${id}".`);
}
