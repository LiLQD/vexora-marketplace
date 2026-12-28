import { AppError } from '../../../shared/errors/app-error.js';
import { displayNameProblem, type ProfileRepository } from '../domain/display-name.js';
import type { User } from '../domain/user.js';

export class UpdateProfile {
  constructor(private readonly profiles: ProfileRepository) {}

  /** An empty name clears it. A missing one is refused, because nothing would change. */
  async execute(userId: string, rawName: string | undefined, signal: AbortSignal): Promise<User> {
    const name = rawName?.trim();
    const problem = name === undefined ? 'is required' : displayNameProblem(name);
    if (problem) {
      throw new AppError('validation', 'validation_failed', 'Invalid profile fields', {
        fields: { display_name: problem },
      });
    }
    const user = await this.profiles.setDisplayName(userId, name || null, signal);
    if (!user) throw new AppError('unauthenticated', 'unauthenticated', 'Log in to continue');
    return user;
  }
}
