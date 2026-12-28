import { AppError } from '../../../shared/errors/app-error.js';
import { type PasswordHasher, passwordProblem } from '../domain/password.js';
import type {
  PasswordChangeNotifier,
  PasswordChangeRepository,
} from '../domain/password-change.js';
import { newToken, tokenDigest } from '../domain/token.js';
import type { User, UserRepository } from '../domain/user.js';
import { notifyPasswordChange } from './notify-password-change.js';

type Input = { user: User; sessionSecret: string; currentPassword: string; newPassword: string };

export class ChangePassword {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
    private readonly changes: PasswordChangeRepository,
    private readonly notifier: PasswordChangeNotifier,
  ) {}

  /** Returns the secret of the session that replaces all of the user's sessions. */
  async execute(
    { user, sessionSecret, currentPassword, newPassword }: Input,
    signal: AbortSignal,
  ): Promise<{ secret: string; notified: boolean }> {
    const problem =
      passwordProblem(newPassword) ??
      (newPassword === currentPassword ? 'must differ from the current password' : undefined);
    const fields = {
      ...(currentPassword === '' && { current_password: 'is required' }),
      ...(problem && { new_password: problem }),
    };
    if (Object.keys(fields).length > 0) {
      const message = 'Invalid password change fields';
      throw new AppError('validation', 'validation_failed', message, { fields });
    }

    const found = await this.users.findByEmail(user.email, signal);
    const currentSession = tokenDigest(sessionSecret);
    if (!found?.passwordHash || found.user.id !== user.id || !currentSession) throw sessionEnded();
    if (!(await this.passwords.verify(currentPassword, found.passwordHash))) {
      throw new AppError('validation', 'incorrect_password', 'Current password is incorrect', {
        fields: { current_password: 'is incorrect' },
      });
    }
    // Hashed before the transaction, so no lock is held meanwhile.
    const newHash = await this.passwords.hash(newPassword);
    const { token: secret, digest: newSession } = newToken();
    const changed = await this.changes.change(
      { userId: user.id, checkedHash: found.passwordHash, newHash, currentSession, newSession },
      signal,
    );
    if (!changed) throw sessionEnded();
    return { secret, notified: await notifyPasswordChange(this.notifier, user.email) };
  }
}

/** Another change, a reset, or a logout ended the session while this change was running. */
function sessionEnded(): AppError {
  return new AppError('unauthenticated', 'unauthenticated', 'Log in to continue');
}
