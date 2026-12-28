import { AppError } from '../../../shared/errors/app-error.js';
import {
  type AccountStatusNotifier,
  type AccountStatusRepository,
  SETTABLE_STATUSES,
  type SettableStatus,
} from '../domain/account-status.js';
import type { PasswordHasher } from '../domain/password.js';
import { plainTextProblem } from '../../../shared/text/plain-text.js';
import { tokenDigest } from '../domain/token.js';
import type { User, UserRepository } from '../domain/user.js';
import { adminRequired, userNotFound, userNotVerified } from './admin-errors.js';
import { checkCurrentPassword, sessionEnded } from './current-password.js';
import { notify } from '../../../shared/email/notify.js';
import { isUuid } from '../../../shared/text/uuid.js';

type Input = {
  actor: User;
  sessionSecret: string;
  currentPassword: string;
  targetId: string;
  status: string;
  /** Kept in the audit log only. */
  reason: string;
  requestId: string;
};

export class ChangeAccountStatus {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
    private readonly accounts: AccountStatusRepository,
    private readonly notifier: AccountStatusNotifier,
  ) {}

  async execute(
    input: Input,
    signal: AbortSignal,
  ): Promise<{ status: SettableStatus; notified: boolean }> {
    const { actor, sessionSecret, currentPassword, requestId } = input;
    const status = SETTABLE_STATUSES.find((settable) => settable === input.status);
    const reason = input.reason.trim();
    const problem = reason === '' ? 'is required' : plainTextProblem(reason, 200);
    if (!status || problem || currentPassword === '') {
      const fields = {
        ...(!status && { status: `must be one of: ${SETTABLE_STATUSES.join(', ')}` }),
        ...(problem && { reason: problem }),
        ...(currentPassword === '' && { current_password: 'is required' }),
      };
      throw new AppError('validation', 'validation_failed', 'Invalid status fields', { fields });
    }

    const currentSession = tokenDigest(sessionSecret);
    if (!currentSession) throw sessionEnded();
    const checkedHash = await checkCurrentPassword(
      this.users,
      this.passwords,
      actor.id,
      currentPassword,
      signal,
    );
    if (!isUuid(input.targetId)) throw userNotFound();
    const targetId = input.targetId.toLowerCase();
    // As another active admin always asks, this can never remove the last one.
    if (targetId === actor.id) {
      const message = 'Admins cannot change the status of their own account';
      throw new AppError('conflict', 'own_account', message);
    }
    const outcome = await this.accounts.change(
      { actorId: actor.id, checkedHash, currentSession, targetId, status, reason, requestId },
      signal,
    );
    if (outcome === 'session_ended') throw sessionEnded();
    if (outcome === 'not_admin') throw adminRequired();
    if (outcome === 'user_not_found') throw userNotFound();
    if (outcome === 'user_not_verified') throw userNotVerified();
    const { email, changed } = outcome;
    if (!changed) return { status, notified: true };
    const notified = await notify((limit) =>
      status === 'suspended'
        ? this.notifier.accountSuspended(email, limit)
        : this.notifier.accountRestored(email, limit),
    );
    return { status, notified };
  }
}
