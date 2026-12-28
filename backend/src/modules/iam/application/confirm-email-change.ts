import { AppError } from '../../../shared/errors/app-error.js';
import type { EmailChangeMessages, EmailChangeRepository } from '../domain/email-change.js';
import { newToken, tokenDigest } from '../domain/token.js';
import type { User } from '../domain/user.js';
import { sessionEnded } from './current-password.js';
import { emailTaken } from './email-taken.js';
import { notify } from '../../../shared/email/notify.js';

type Input = {
  userId: string;
  sessionSecret: string;
  userAgent: string | null;
  token: string;
};

export class ConfirmEmailChange {
  constructor(
    private readonly changes: EmailChangeRepository,
    private readonly messages: EmailChangeMessages,
  ) {}

  /** Returns the secret of the session that replaces all of the user's sessions. */
  async execute(
    { userId, sessionSecret, userAgent, token }: Input,
    signal: AbortSignal,
  ): Promise<{ user: User; secret: string; notified: boolean }> {
    const currentSession = tokenDigest(sessionSecret);
    if (!currentSession) throw sessionEnded();
    const digest = tokenDigest(token);
    if (!digest) throw invalidToken();
    const { token: secret, digest: newSession } = newToken();
    const outcome = await this.changes.confirm(
      { userId, digest, currentSession, newSession, userAgent },
      signal,
    );
    if (outcome === 'session_ended') throw sessionEnded();
    if (outcome === 'invalid_token') throw invalidToken();
    if (outcome === 'email_taken') throw emailTaken();
    const { user, previousEmail } = outcome;
    const notified = await notify((limit) => this.messages.emailChanged(previousEmail, limit));
    return { user, secret, notified };
  }
}

function invalidToken(): AppError {
  const message = 'Email change token is invalid or expired';
  return new AppError('validation', 'invalid_email_change_token', message);
}
