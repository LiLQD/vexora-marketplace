import type { OnModuleInit } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import type { EmailTokenRepository } from '../../domain/email-token.js';
import type { TokenDigest } from '../../domain/token.js';
import { type EmailTokenTable, users } from './schema.js';

// Database time only, so every API process agrees. statement_timestamp() is the
// same throughout a statement; clock_timestamp() also counts time spent waiting for locks.
const statementTime = sql`statement_timestamp()`;
export const clockTime = sql`clock_timestamp()`;

/**
 * Every change locks the user row first, so resends and confirmations take turns.
 * Subclasses add what confirming a token does.
 */
export abstract class PostgresEmailTokenRepository implements EmailTokenRepository, OnModuleInit {
  constructor(
    protected readonly database: Database,
    private readonly table: EmailTokenTable,
    private readonly eligibleStatus: 'pending_verification' | 'active',
    private readonly unavailableMessage: string,
  ) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(this.table).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('IAM schema unavailable; run make migrate', { cause });
    }
  }

  async reserve(email: string, digest: TokenDigest, signal: AbortSignal): Promise<boolean> {
    return this.translated('reserve email token', () =>
      this.database.transaction(signal, async (tx) => {
        const [user] = await tx
          .select({ id: users.id, status: users.status })
          .from(users)
          .where(eq(users.email, email))
          .for('update');
        if (user?.status !== this.eligibleStatus) return false;

        const reserved = await tx
          .insert(this.table)
          .values({
            userId: user.id,
            tokenHash: digest,
            createdAt: statementTime,
            expiresAt: sql`${statementTime} + interval '30 minutes'`,
            deliveryState: 'sending',
          })
          .onConflictDoUpdate({
            target: this.table.userId,
            set: {
              tokenHash: sql`excluded.token_hash`,
              createdAt: sql`excluded.created_at`,
              expiresAt: sql`excluded.expires_at`,
              consumedAt: null,
              deliveryState: 'sending',
            },
            // A resend needs a failed delivery or 60 seconds since the last reservation.
            setWhere: or(
              eq(this.table.deliveryState, 'failed'),
              lte(this.table.createdAt, sql`${clockTime} - interval '60 seconds'`),
            ),
          })
          .returning({ userId: this.table.userId });
        return reserved.length === 1;
      }),
    );
  }

  async finishDelivery(digest: TokenDigest, sent: boolean, signal: AbortSignal): Promise<void> {
    await this.translated('record token delivery', () =>
      this.database.transaction(signal, async (tx) => {
        await tx
          .update(this.table)
          .set({ deliveryState: sent ? 'sent' : 'failed' })
          .where(
            and(
              eq(this.table.tokenHash, digest),
              eq(this.table.deliveryState, 'sending'),
              isNull(this.table.consumedAt),
            ),
          );
      }),
    );
  }

  async isUsable(digest: TokenDigest, signal: AbortSignal): Promise<boolean> {
    return this.translated('check email token', () =>
      this.database.transaction(signal, async (tx) => {
        const found = await tx
          .select({ userId: this.table.userId })
          .from(this.table)
          .where(this.usable(digest));
        return found.length === 1;
      }),
    );
  }

  /**
   * Uses the token within the caller's transaction and returns its owner's ID,
   * leaving the user row locked. Returns undefined when the token cannot be used.
   */
  protected async consume(tx: Transaction, digest: TokenDigest): Promise<string | undefined> {
    const { table } = this;
    const [owner] = await tx
      .select({ userId: table.userId })
      .from(table)
      .where(eq(table.tokenHash, digest));
    if (!owner) return undefined;
    const [user] = await tx
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, owner.userId))
      .for('update');
    if (user?.status !== this.eligibleStatus) return undefined;

    // Check the token again: a resend may have replaced it before the lock was granted.
    const consumed = await tx
      .update(table)
      .set({ consumedAt: clockTime })
      .where(this.usable(digest))
      .returning({ userId: table.userId });
    return consumed[0]?.userId;
  }

  private usable(digest: TokenDigest) {
    return and(
      eq(this.table.tokenHash, digest),
      isNull(this.table.consumedAt),
      gt(this.table.expiresAt, clockTime),
      inArray(this.table.deliveryState, ['sending', 'sent']),
    );
  }

  protected async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, this.unavailableMessage);
    }
  }
}
