import { AppError } from '../../../shared/errors/app-error.js';
import { type PasswordHasher, passwordProblem } from '../domain/password.js';
import type { PasswordChangeNotifier } from '../domain/password-change.js';
import type { PasswordResetRepository } from '../domain/password-reset.js';
import { tokenDigest } from '../domain/token.js';
import { notify } from '../../../shared/email/notify.js';

export class ConfirmPasswordReset {
  constructor(
    private readonly resets: PasswordResetRepository,
    private readonly passwords: PasswordHasher,
    private readonly notifier: PasswordChangeNotifier,
  ) {}

  async execute(
    token: string,
    password: string,
    signal: AbortSignal,
  ): Promise<{ email: string; notified: boolean }> {
    const problem = passwordProblem(password);
    if (problem) {
      throw new AppError('validation', 'validation_failed', 'Invalid password reset fields', {
        fields: { password: problem },
      });
    }
    const digest = tokenDigest(token);
    // Checked before hashing, so made-up tokens cannot trigger expensive work.
    if (!digest || !(await this.resets.isUsable(digest, signal))) throw invalidToken();
    // Hashed before the transaction, so no lock is held meanwhile.
    const passwordHash = await this.passwords.hash(password);
    const email = await this.resets.confirm(digest, passwordHash, signal);
    if (email === undefined) throw invalidToken();
    const notified = await notify((limit) => this.notifier.passwordChanged(email, limit));
    return { email, notified };
  }
}

function invalidToken(): AppError {
  const message = 'Password reset token is invalid or expired';
  return new AppError('validation', 'invalid_reset_token', message);
}
