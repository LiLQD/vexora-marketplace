import type { OnModuleInit } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { TokenDigest } from '../../domain/token.js';
import type { VerificationRepository } from '../../domain/verification.js';
import { emailVerifications, users } from './schema.js';

// Database time only, so every API process agrees. statement_timestamp() is the
// same throughout a statement; clock_timestamp() also counts time spent waiting for locks.
const statementTime = sql`statement_timestamp()`;
const clockTime = sql`clock_timestamp()`;

const usable = (digest: TokenDigest) =>
  and(
    eq(emailVerifications.tokenHash, digest),
    isNull(emailVerifications.consumedAt),
    gt(emailVerifications.expiresAt, clockTime),
    inArray(emailVerifications.deliveryState, ['sending', 'sent']),
  );

/** Every change locks the user row first, so resends and confirmations take turns. */
export class PostgresVerificationRepository implements VerificationRepository, OnModuleInit {
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(emailVerifications).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('IAM schema unavailable; run make migrate', { cause });
    }
  }

  async reserve(email: string, digest: TokenDigest, signal: AbortSignal): Promise<boolean> {
    return this.translated('reserve email verification', () =>
      this.database.transaction(signal, async (tx) => {
        const [user] = await tx
          .select({ id: users.id, status: users.status })
          .from(users)
          .where(eq(users.email, email))
          .for('update');
        if (user?.status !== 'pending_verification') return false;

        const reserved = await tx
          .insert(emailVerifications)
          .values({
            userId: user.id,
            tokenHash: digest,
            createdAt: statementTime,
            expiresAt: sql`${statementTime} + interval '30 minutes'`,
            deliveryState: 'sending',
          })
          .onConflictDoUpdate({
            target: emailVerifications.userId,
            set: {
              tokenHash: sql`excluded.token_hash`,
              createdAt: sql`excluded.created_at`,
              expiresAt: sql`excluded.expires_at`,
              consumedAt: null,
              deliveryState: 'sending',
            },
            // A resend needs a failed delivery or 60 seconds since the last reservation.
            setWhere: or(
              eq(emailVerifications.deliveryState, 'failed'),
              lte(emailVerifications.createdAt, sql`${clockTime} - interval '60 seconds'`),
            ),
          })
          .returning({ userId: emailVerifications.userId });
        return reserved.length === 1;
      }),
    );
  }

  async finishDelivery(digest: TokenDigest, sent: boolean, signal: AbortSignal): Promise<void> {
    await this.translated('record verification delivery', () =>
      this.database.transaction(signal, async (tx) => {
        await tx
          .update(emailVerifications)
          .set({ deliveryState: sent ? 'sent' : 'failed' })
          .where(
            and(
              eq(emailVerifications.tokenHash, digest),
              eq(emailVerifications.deliveryState, 'sending'),
              isNull(emailVerifications.consumedAt),
            ),
          );
      }),
    );
  }

  async isUsable(digest: TokenDigest, signal: AbortSignal): Promise<boolean> {
    return this.translated('check email verification', () =>
      this.database.transaction(signal, async (tx) => {
        const found = await tx
          .select({ userId: emailVerifications.userId })
          .from(emailVerifications)
          .where(usable(digest));
        return found.length === 1;
      }),
    );
  }

  async confirm(digest: TokenDigest, passwordHash: string, signal: AbortSignal): Promise<boolean> {
    return this.translated('confirm email verification', () =>
      this.database.transaction(signal, async (tx) => {
        const [owner] = await tx
          .select({ userId: emailVerifications.userId })
          .from(emailVerifications)
          .where(eq(emailVerifications.tokenHash, digest));
        if (!owner) return false;
        const [user] = await tx
          .select({ status: users.status })
          .from(users)
          .where(eq(users.id, owner.userId))
          .for('update');
        if (user?.status !== 'pending_verification') return false;

        // Check the token again: a resend may have replaced it before the lock was granted.
        const consumed = await tx
          .update(emailVerifications)
          .set({ consumedAt: clockTime })
          .where(usable(digest))
          .returning({ userId: emailVerifications.userId });
        if (consumed.length === 0) return false;

        const activated = await tx
          .update(users)
          .set({
            passwordHash,
            status: 'active',
            emailVerifiedAt: clockTime,
            updatedAt: clockTime,
          })
          .where(and(eq(users.id, owner.userId), eq(users.status, 'pending_verification')))
          .returning({ id: users.id });
        // Throwing rolls back, which leaves the token usable.
        if (activated.length !== 1) throw new Error('verification account changed unexpectedly');
        return true;
      }),
    );
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      const message = 'Verification is temporarily unavailable';
      throw translateDatabaseError(error, operation, message);
    }
  }
}
