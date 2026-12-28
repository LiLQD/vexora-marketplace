import { AppError } from '../../../shared/errors/app-error.js';
import type { AccountStatusNotifier, AccountStatusRepository } from '../domain/account-status.js';
import type { PasswordHasher } from '../domain/password.js';
import { tokenDigest } from '../domain/token.js';
import type { User, UserRepository } from '../domain/user.js';
import { lastAdmin } from './admin-errors.js';
import { checkCurrentPassword, sessionEnded } from './current-password.js';
import { notify } from '../../../shared/email/notify.js';

type Input = { user: User; sessionSecret: string; currentPassword: string; requestId: string };

export class DeactivateAccount {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
    private readonly accounts: AccountStatusRepository,
    private readonly notifier: AccountStatusNotifier,
  ) {}

  /** Only an admin can restore the account afterwards. */
  async execute(
    { user, sessionSecret, currentPassword, requestId }: Input,
    signal: AbortSignal,
  ): Promise<{ notified: boolean }> {
    if (currentPassword === '') {
      throw new AppError('validation', 'validation_failed', 'Invalid deactivation fields', {
        fields: { current_password: 'is required' },
      });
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
    const deactivation = { userId: user.id, checkedHash, currentSession, requestId };
    const outcome = await this.accounts.deactivate(deactivation, signal);
    if (outcome === 'session_ended') throw sessionEnded();
    if (outcome === 'last_admin') throw lastAdmin();
    return {
      notified: await notify((limit) => this.notifier.accountDeactivated(user.email, limit)),
    };
  }
}
