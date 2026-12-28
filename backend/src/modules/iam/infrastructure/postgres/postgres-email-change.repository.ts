import { and, eq } from 'drizzle-orm';
import type { Database } from '../../../../shared/database/database.js';
import type {
  EmailChangeConfirmation,
  EmailChangeRepository,
  EmailChangeRequest,
} from '../../domain/email-change.js';
import {
  clockTime,
  freshToken,
  PostgresEmailTokenDelivery,
  replaceable,
} from './postgres-email-token.repository.js';
import { insertSession, lockAccount } from './postgres-session.repository.js';
import { isEmailTaken, publicUser } from './postgres-user.repository.js';
import { emailChanges, passwordResets, sessions, users } from './schema.js';

export class PostgresEmailChangeRepository
  extends PostgresEmailTokenDelivery
  implements EmailChangeRepository
{
  constructor(database: Database) {
    super(database, emailChanges, 'Email changes are temporarily unavailable');
  }

  async reserve(request: EmailChangeRequest, signal: AbortSignal) {
    const { userId, checkedHash, currentSession, newEmail, digest } = request;
    return this.translated('reserve email change', () =>
      this.database.transaction(signal, async (tx) => {
        const account = await lockAccount(tx, userId, currentSession);
        if (account?.passwordHash !== checkedHash) return 'session_ended';
        // Only an early answer: the unique constraint decides when confirming.
        const taken = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, newEmail));
        if (taken.length > 0) return 'email_taken';

        const change = { ...freshToken(digest), newEmail };
        const reserved = await tx
          .insert(emailChanges)
          .values({ userId, ...change })
          .onConflictDoUpdate({
            target: emailChanges.userId,
            set: change,
            setWhere: replaceable(emailChanges),
          })
          .returning({ userId: emailChanges.userId });
        return reserved.length === 1 ? 'reserved' : 'cooldown';
      }),
    );
  }

  async confirm(confirmation: EmailChangeConfirmation, signal: AbortSignal) {
    const { userId, digest, currentSession, newSession, userAgent } = confirmation;
    return this.translated('confirm email change', async () => {
      try {
        return await this.database.transaction(signal, async (tx) => {
          const account = await lockAccount(tx, userId, currentSession);
          if (!account) return 'session_ended';
          const [change] = await tx
            .update(emailChanges)
            .set({ consumedAt: clockTime })
            .where(and(this.usable(digest), eq(emailChanges.userId, userId)))
            .returning({ newEmail: emailChanges.newEmail });
          if (!change) return 'invalid_token';

          const [user] = await tx
            .update(users)
            .set({ email: change.newEmail, emailVerifiedAt: clockTime, updatedAt: clockTime })
            .where(eq(users.id, userId))
            .returning(publicUser);
          await tx.delete(sessions).where(eq(sessions.userId, userId));
          // Its token went to the previous mailbox.
          await tx.delete(passwordResets).where(eq(passwordResets.userId, userId));
          await insertSession(tx, userId, newSession, userAgent);
          return { user: user!, previousEmail: account.email };
        });
      } catch (error) {
        // Rolled back, so the token still works if the address becomes free.
        if (isEmailTaken(error)) return 'email_taken';
        throw error;
      }
    });
  }
}
