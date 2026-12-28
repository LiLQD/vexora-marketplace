import { AppError } from '../../../shared/errors/app-error.js';
import type { PasswordHasher } from '../domain/password.js';
import type { SessionRepository } from '../domain/session.js';
import { newToken, tokenDigest } from '../domain/token.js';
import { isValidEmail, type User, type UserRepository } from '../domain/user.js';

type Input = {
  email: string;
  password: string;
  userAgent: string | null;
  /** From the cookie the client already has, or empty. */
  previousSecret: string;
};

export class LogIn {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
    private readonly sessions: SessionRepository,
  ) {}

  /**
   * Expects a canonical email. Every refusal costs one password check, and looks
   * the same unless the password is right.
   * Success ends the session of `previousSecret`, whose cookie the new one replaces.
   */
  async execute(
    { email, password, userAgent, previousSecret }: Input,
    signal: AbortSignal,
  ): Promise<{ user: User; secret: string }> {
    const found = isValidEmail(email) ? await this.users.findByEmail(email, signal) : undefined;
    // Unverified accounts have no hash, so they are checked like unknown ones.
    const matches = await this.passwords.verify(password, found?.passwordHash ?? undefined);
    if (!found?.passwordHash || !matches) throw refused();
    // Only someone with the password learns this. Creating the session checks it again.
    if (found.user.status === 'suspended') {
      throw new AppError('forbidden', 'account_suspended', 'This account is suspended');
    }
    if (found.user.status === 'deactivated') {
      throw new AppError('forbidden', 'account_deactivated', 'This account is deactivated');
    }
    const { token: secret, digest } = newToken();
    const session = {
      userId: found.user.id,
      digest,
      checkedEmail: found.user.email,
      checkedHash: found.passwordHash,
      userAgent,
      replaced: tokenDigest(previousSecret),
    };
    if (!(await this.sessions.create(session, signal))) throw refused();
    return { user: found.user, secret };
  }
}

function refused(): AppError {
  return new AppError('unauthenticated', 'invalid_credentials', 'Email or password is incorrect');
}
