import type { OnModuleInit } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import type { EmailTokenDelivery, EmailTokenRepository } from '../../domain/email-token.js';
import type { TokenDigest } from '../../domain/token.js';
import { type emailChanges, type EmailTokenTable, users } from './schema.js';

// Database time only, so every API process agrees. statement_timestamp() is the
// same throughout a statement; clock_timestamp() also counts time spent waiting for locks.
const statementTime = sql`statement_timestamp()`;
export const clockTime = sql`clock_timestamp()`;

/** The columns of a new token that is about to be sent. */
export const freshToken = (digest: TokenDigest) => ({
  tokenHash: digest,
  createdAt: statementTime,
  expiresAt: sql`${statementTime} + interval '30 minutes'`,
  consumedAt: null,
  deliveryState: 'sending' as const,
});

type AnyTokenTable = EmailTokenTable | typeof emailChanges;

/** A resend needs a failed delivery or 60 seconds since the last reservation. */
export const replaceable = (table: AnyTokenTable) =>
  or(
    eq(table.deliveryState, 'failed'),
    lte(table.createdAt, sql`${clockTime} - interval '60 seconds'`),
  );

/** What every table of emailed tokens shares. */
export abstract class PostgresEmailTokenDelivery implements EmailTokenDelivery, OnModuleInit {
  constructor(
    protected readonly database: Database,
    private readonly tokens: AnyTokenTable,
    private readonly unavailableMessage: string,
  ) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(this.tokens).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('IAM schema unavailable; run make migrate', { cause });
    }
  }

  async finishDelivery(digest: TokenDigest, sent: boolean, signal: AbortSignal): Promise<void> {
    await this.translated('record token delivery', () =>
      this.database.transaction(signal, async (tx) => {
        await tx
          .update(this.tokens)
          .set({ deliveryState: sent ? 'sent' : 'failed' })
          .where(
            and(
              eq(this.tokens.tokenHash, digest),
              eq(this.tokens.deliveryState, 'sending'),
              isNull(this.tokens.consumedAt),
            ),
          );
      }),
    );
  }

  protected usable(digest: TokenDigest) {
    return and(
      eq(this.tokens.tokenHash, digest),
      isNull(this.tokens.consumedAt),
      gt(this.tokens.expiresAt, clockTime),
      inArray(this.tokens.deliveryState, ['sending', 'sent']),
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

/**
 * Every change locks the user row first, so resends and confirmations take turns.
 * Subclasses add what confirming a token does.
 */
export abstract class PostgresEmailTokenRepository
  extends PostgresEmailTokenDelivery
  implements EmailTokenRepository
{
  constructor(
    database: Database,
    private readonly table: EmailTokenTable,
    private readonly eligibleStatus: 'pending_verification' | 'active',
    unavailableMessage: string,
  ) {
    super(database, table, unavailableMessage);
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

        const token = freshToken(digest);
        const reserved = await tx
          .insert(this.table)
          .values({ userId: user.id, ...token })
          .onConflictDoUpdate({
            target: this.table.userId,
            set: token,
            setWhere: replaceable(this.table),
          })
          .returning({ userId: this.table.userId });
        return reserved.length === 1;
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
}
