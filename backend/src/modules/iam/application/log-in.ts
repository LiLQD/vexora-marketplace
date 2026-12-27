import { AppError } from '../../../shared/errors/app-error.js';
import type { PasswordHasher } from '../domain/password.js';
import type { SessionRepository } from '../domain/session.js';
import { newToken } from '../domain/token.js';
import { isValidEmail, type User, type UserRepository } from '../domain/user.js';

export class LogIn {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
    private readonly sessions: SessionRepository,
  ) {}

  /** Expects a canonical email. Every refusal looks the same and costs one password check. */
  async execute(
    email: string,
    password: string,
    signal: AbortSignal,
  ): Promise<{ user: User; secret: string }> {
    const found = isValidEmail(email) ? await this.users.findByEmail(email, signal) : undefined;
    // Unverified accounts have no hash, so they are checked like unknown ones.
    const matches = await this.passwords.verify(password, found?.passwordHash ?? undefined);
    if (!found || !matches) throw refused();
    const { token: secret, digest } = newToken();
    if (!(await this.sessions.create(found.user.id, digest, signal))) throw refused();
    return { user: found.user, secret };
  }
}

function refused(): AppError {
  return new AppError('unauthenticated', 'invalid_credentials', 'Email or password is incorrect');
}
