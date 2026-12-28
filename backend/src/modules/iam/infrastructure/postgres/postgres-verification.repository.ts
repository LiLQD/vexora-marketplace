import { and, eq } from 'drizzle-orm';
import type { Database } from '../../../../shared/database/database.js';
import type { TokenDigest } from '../../domain/token.js';
import type { VerificationRepository } from '../../domain/verification.js';
import { clockTime, PostgresEmailTokenRepository } from './postgres-email-token.repository.js';
import { emailVerifications, users } from './schema.js';

export class PostgresVerificationRepository
  extends PostgresEmailTokenRepository
  implements VerificationRepository
{
  constructor(database: Database) {
    const unavailable = 'Verification is temporarily unavailable';
    super(database, emailVerifications, 'pending_verification', unavailable);
  }

  async confirm(digest: TokenDigest, passwordHash: string, signal: AbortSignal): Promise<boolean> {
    return this.translated('confirm email verification', () =>
      this.database.transaction(signal, async (tx) => {
        const userId = await this.consume(tx, digest);
        if (userId === undefined) return false;
        const activated = await tx
          .update(users)
          .set({
            passwordHash,
            status: 'active',
            emailVerifiedAt: clockTime,
            updatedAt: clockTime,
          })
          .where(and(eq(users.id, userId), eq(users.status, 'pending_verification')))
          .returning({ id: users.id });
        // Throwing rolls back, which leaves the token usable.
        if (activated.length !== 1) throw new Error('verification account changed unexpectedly');
        return true;
      }),
    );
  }
}
