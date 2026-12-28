import type { UserRepository } from '../domain/user.js';

/** For other modules: how to reach a user, and nothing else about them. */
export class UserContacts {
  constructor(private readonly users: UserRepository) {}

  /** Returns undefined for an unknown user. Only active users can log in. */
  async find(
    userId: string,
    signal: AbortSignal,
  ): Promise<{ email: string; active: boolean } | undefined> {
    const found = await this.users.findById(userId, signal);
    return found && { email: found.user.email, active: found.user.status === 'active' };
  }
}
