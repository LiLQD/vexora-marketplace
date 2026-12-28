import type { OnModuleInit } from '@nestjs/common';
import { and, eq, gt, lte, or, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import type { SessionRepository } from '../../domain/session.js';
import type { TokenDigest } from '../../domain/token.js';
import type { User } from '../../domain/user.js';
import { publicUser } from './postgres-user.repository.js';
import { sessions, users } from './schema.js';

// Database time only, so every API process agrees.
const now = sql`statement_timestamp()`;
const idleLimit = sql`${now} - interval '7 days'`;

export class PostgresSessionRepository implements SessionRepository, OnModuleInit {
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(sessions).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('IAM schema unavailable; run make migrate', { cause });
    }
  }

  async create(
    userId: string,
    digest: TokenDigest,
    signal: AbortSignal,
    replaced?: TokenDigest,
  ): Promise<boolean> {
    return this.translated('create session', () =>
      this.database.transaction(signal, async (tx) => {
        // Locking the user makes simultaneous logins take turns cleaning up.
        const [user] = await tx
          .select({ status: users.status })
          .from(users)
          .where(eq(users.id, userId))
          .for('update');
        if (user?.status !== 'active') return false;
        await tx
          .delete(sessions)
          .where(
            and(
              eq(sessions.userId, userId),
              or(lte(sessions.expiresAt, now), lte(sessions.lastUsedAt, idleLimit)),
            ),
          );
        if (replaced) await tx.delete(sessions).where(eq(sessions.secretHash, replaced));
        await tx.insert(sessions).values({
          userId,
          secretHash: digest,
          createdAt: now,
          lastUsedAt: now,
          expiresAt: sql`${now} + interval '30 days'`,
        });
        return true;
      }),
    );
  }

  async findUser(digest: TokenDigest, signal: AbortSignal): Promise<User | undefined> {
    return this.translated('find session', () =>
      this.database.transaction(signal, async (tx) => {
        const [found] = await tx
          .select({
            user: publicUser,
            stale: sql<boolean>`${sessions.lastUsedAt} <= ${now} - interval '5 minutes'`,
          })
          .from(sessions)
          .innerJoin(users, eq(users.id, sessions.userId))
          .where(
            and(
              eq(sessions.secretHash, digest),
              gt(sessions.expiresAt, now),
              gt(sessions.lastUsedAt, idleLimit),
              eq(users.status, 'active'),
            ),
          );
        // Recorded at most every five minutes, so most requests only read.
        if (found?.stale) {
          await tx.update(sessions).set({ lastUsedAt: now }).where(eq(sessions.secretHash, digest));
        }
        return found?.user;
      }),
    );
  }

  async remove(digest: TokenDigest, signal: AbortSignal): Promise<void> {
    await this.translated('remove session', () =>
      this.database.transaction(signal, async (tx) => {
        await tx.delete(sessions).where(eq(sessions.secretHash, digest));
      }),
    );
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, 'Sessions are temporarily unavailable');
    }
  }
}
