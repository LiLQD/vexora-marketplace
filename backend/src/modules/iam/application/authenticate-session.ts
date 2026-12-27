import { AppError } from '../../../shared/errors/app-error.js';
import type { SessionRepository } from '../domain/session.js';
import { tokenDigest } from '../domain/token.js';
import type { User } from '../domain/user.js';

export class AuthenticateSession {
  constructor(private readonly sessions: SessionRepository) {}

  async execute(secret: string, signal: AbortSignal): Promise<User> {
    const digest = tokenDigest(secret);
    const user = digest && (await this.sessions.findUser(digest, signal));
    if (!user) throw new AppError('unauthenticated', 'unauthenticated', 'Log in to continue');
    return user;
  }
}
