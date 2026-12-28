import type { ActiveUserRepository } from '../domain/user.js';

/** For other modules: which users have an active account. */
export class ActiveUsers {
  constructor(private readonly users: ActiveUserRepository) {}

  /** Returns the active ones of these users. */
  async among(userIds: readonly string[], signal: AbortSignal): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    return new Set(await this.users.findActive(userIds, signal));
  }
}
