import { AppError } from '../../../shared/errors/app-error.js';
import { type PasswordHasher, passwordProblem } from '../domain/password.js';
import type {
  PasswordChangeNotifier,
  PasswordChangeRepository,
} from '../domain/password-change.js';
import { newToken, tokenDigest } from '../domain/token.js';
import type { User, UserRepository } from '../domain/user.js';
import { checkCurrentPassword, sessionEnded } from './current-password.js';
import { notify } from '../../../shared/email/notify.js';

type Input = {
  user: User;
  sessionSecret: string;
  userAgent: string | null;
  currentPassword: string;
  newPassword: string;
};

export class ChangePassword {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
    private readonly changes: PasswordChangeRepository,
    private readonly notifier: PasswordChangeNotifier,
  ) {}

  /** Returns the secret of the session that replaces all of the user's sessions. */
  async execute(
    { user, sessionSecret, userAgent, currentPassword, newPassword }: Input,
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

    const currentSession = tokenDigest(sessionSecret);
    if (!currentSession) throw sessionEnded();
    const checkedHash = await checkCurrentPassword(
      this.users,
      this.passwords,
      user.id,
      currentPassword,
      signal,
    );
    // Hashed before the transaction, so no lock is held meanwhile.
    const newHash = await this.passwords.hash(newPassword);
    const { token: secret, digest: newSession } = newToken();
    const changed = await this.changes.change(
      { userId: user.id, checkedHash, newHash, currentSession, newSession, userAgent },
      signal,
    );
    if (!changed) throw sessionEnded();
    const notified = await notify((limit) => this.notifier.passwordChanged(user.email, limit));
    return { secret, notified };
  }
}
