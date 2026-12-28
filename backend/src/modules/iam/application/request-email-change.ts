import { AppError } from '../../../shared/errors/app-error.js';
import type { EmailChangeMessages, EmailChangeRepository } from '../domain/email-change.js';
import type { PasswordHasher } from '../domain/password.js';
import { newToken, tokenDigest } from '../domain/token.js';
import { isValidEmail, type User, type UserRepository } from '../domain/user.js';
import { checkCurrentPassword, sessionEnded } from './current-password.js';
import { emailTaken } from './email-taken.js';
import { notify } from '../../../shared/email/notify.js';
import { deliverToken, EmailTokenFailure } from './request-email-token.js';

type Input = { user: User; sessionSecret: string; newEmail: string; currentPassword: string };

export class RequestEmailChange {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
    private readonly changes: EmailChangeRepository,
    private readonly messages: EmailChangeMessages,
  ) {}

  /** Expects a canonical new email. Throws when the token could not be sent. */
  async execute(
    { user, sessionSecret, newEmail, currentPassword }: Input,
    signal: AbortSignal,
  ): Promise<{ notified: boolean; recorded: boolean }> {
    const problem = !isValidEmail(newEmail)
      ? 'must be a conventional ASCII email address of at most 254 bytes'
      : newEmail === user.email && 'must differ from the current email';
    const fields = {
      ...(currentPassword === '' && { current_password: 'is required' }),
      ...(problem && { new_email: problem }),
    };
    if (Object.keys(fields).length > 0) {
      const message = 'Invalid email change fields';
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
    const { token, digest } = newToken();
    const request = { userId: user.id, checkedHash, currentSession, newEmail, digest };
    const outcome = await this.changes.reserve(request, signal);
    if (outcome === 'session_ended') throw sessionEnded();
    if (outcome === 'email_taken') throw emailTaken();
    if (outcome === 'cooldown') {
      const message = 'An email change was requested less than a minute ago; retry later';
      throw new AppError('throttled', 'rate_limited', message);
    }

    // The current address is told even if delivery fails: an unclear failure may have delivered.
    const [notified, failure] = await Promise.all([
      notify((limit) => this.messages.emailChangeRequested(user.email, limit)),
      deliverToken(this.changes, digest, () =>
        this.messages.sendEmailChange(newEmail, token, signal),
      ).then(
        () => undefined,
        (error: unknown) => error,
      ),
    ]);
    // The token was sent and works, although that could not be recorded.
    const recorded = failure === undefined;
    if (recorded || (failure instanceof EmailTokenFailure && failure.stage === 'finish')) {
      return { notified, recorded };
    }
    const message = 'The confirmation email could not be sent; retry later';
    throw new AppError('unavailable', 'email_unavailable', message, { cause: failure });
  }
}
