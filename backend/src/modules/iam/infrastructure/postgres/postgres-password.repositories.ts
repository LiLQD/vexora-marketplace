import { and, eq } from 'drizzle-orm';
import { translateDatabaseError } from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import type { PasswordChange, PasswordChangeRepository } from '../../domain/password-change.js';
import type { PasswordResetRepository } from '../../domain/password-reset.js';
import type { TokenDigest } from '../../domain/token.js';
import { clockTime, PostgresEmailTokenRepository } from './postgres-email-token.repository.js';
import { insertSession, lockAccount } from './postgres-session.repository.js';
import { emailChanges, passwordResets, sessions, users } from './schema.js';

const UNAVAILABLE = 'Passwords are temporarily unavailable';

/** Expects a locked user row, so no login with the old password can slip in between. */
async function replacePassword(
  tx: Transaction,
  userId: string,
  passwordHash: string,
): Promise<string> {
  const [user] = await tx
    .update(users)
    .set({ passwordHash, updatedAt: clockTime })
    .where(and(eq(users.id, userId), eq(users.status, 'active')))
    .returning({ email: users.email });
  if (!user) throw new Error('password account changed unexpectedly');
  await tx.delete(sessions).where(eq(sessions.userId, userId));
  // Whoever asked for it may be who the owner wants to lock out.
  await tx.delete(emailChanges).where(eq(emailChanges.userId, userId));
  return user.email;
}

export class PostgresPasswordResetRepository
  extends PostgresEmailTokenRepository
  implements PasswordResetRepository
{
  constructor(database: Database) {
    super(database, passwordResets, 'active', UNAVAILABLE);
  }

  async confirm(
    digest: TokenDigest,
    passwordHash: string,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    return this.translated('confirm password reset', () =>
      this.database.transaction(signal, async (tx) => {
        const userId = await this.consume(tx, digest);
        return userId === undefined ? undefined : replacePassword(tx, userId, passwordHash);
      }),
    );
  }
}

export class PostgresPasswordChangeRepository implements PasswordChangeRepository {
  constructor(private readonly database: Database) {}

  async change(change: PasswordChange, signal: AbortSignal): Promise<boolean> {
    const { userId, checkedHash, newHash, currentSession, newSession, userAgent } = change;
    try {
      return await this.database.transaction(signal, async (tx) => {
        const account = await lockAccount(tx, userId, currentSession);
        if (account?.passwordHash !== checkedHash) return false;
        await replacePassword(tx, userId, newHash);
        await tx.delete(passwordResets).where(eq(passwordResets.userId, userId));
        await insertSession(tx, userId, newSession, userAgent);
        return true;
      });
    } catch (error) {
      throw translateDatabaseError(error, 'change password', UNAVAILABLE);
    }
  }
}
