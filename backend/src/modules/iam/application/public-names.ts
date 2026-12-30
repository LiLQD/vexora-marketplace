import type { PublicNameRepository } from '../domain/display-name.js';

/** For other modules: the names that strangers may see. Never an email. */
export class PublicNames {
  constructor(private readonly users: PublicNameRepository) {}

  /** Returns names by user ID. Users who are not active or have no name are left out. */
  async findMany(userIds: readonly string[], signal: AbortSignal): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const found = await this.users.findNames(userIds, signal);
    return new Map(found.map(({ id, name }) => [id, name]));
  }
}
