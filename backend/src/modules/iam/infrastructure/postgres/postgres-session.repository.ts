import type { OnModuleInit } from '@nestjs/common';
import { and, desc, eq, gt, lte, ne, or, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import type { NewSession, SessionRepository } from '../../domain/session.js';
import type { SessionListRepository } from '../../domain/session-list.js';
import type { TokenDigest } from '../../domain/token.js';
import type { User } from '../../domain/user.js';
import { publicUser } from './postgres-user.repository.js';
import { sessions, users } from './schema.js';

// Database time only, so every API process agrees.
const now = sql`statement_timestamp()`;
const idleLimit = sql`${now} - interval '7 days'`;

const live = and(gt(sessions.expiresAt, now), gt(sessions.lastUsedAt, idleLimit));
const isLive = (digest: TokenDigest) => and(eq(sessions.secretHash, digest), live);

export async function insertSession(
  tx: Transaction,
  userId: string,
  digest: TokenDigest,
  userAgent: string | null,
): Promise<void> {
  await tx.insert(sessions).values({
    userId,
    secretHash: digest,
    userAgent,
    createdAt: now,
    lastUsedAt: now,
    expiresAt: sql`${now} + interval '30 days'`,
  });
}

/**
 * Locks an active account and then the session, so changes take turns. Returns
 * undefined unless the session is live and belongs to the account.
 */
export async function lockAccount(
  tx: Transaction,
  userId: string,
  session: TokenDigest,
): Promise<{ email: string; passwordHash: string | null } | undefined> {
  const [user] = await tx
    .select({ email: users.email, status: users.status, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId))
    .for('update');
  if (user?.status !== 'active') return undefined;
  // Locked, so a logout either comes first and is seen here, or finds the session gone.
  const found = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(isLive(session), eq(sessions.userId, userId)))
    .for('update');
  return found.length === 1 ? user : undefined;
}

export class PostgresSessionRepository
  implements SessionRepository, SessionListRepository, OnModuleInit
{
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

  async create(session: NewSession, signal: AbortSignal): Promise<boolean> {
    const { userId, digest, checkedEmail, checkedHash, userAgent, replaced } = session;
    return this.translated('create session', () =>
      this.database.transaction(signal, async (tx) => {
        // Locking the user makes logins and account changes take turns.
        const [user] = await tx
          .select({ email: users.email, status: users.status, passwordHash: users.passwordHash })
          .from(users)
          .where(eq(users.id, userId))
          .for('update');
        if (user?.status !== 'active' || user.passwordHash !== checkedHash) return false;
        if (user.email !== checkedEmail) return false;
        await tx
          .delete(sessions)
          .where(
            and(
              eq(sessions.userId, userId),
              or(lte(sessions.expiresAt, now), lte(sessions.lastUsedAt, idleLimit)),
            ),
          );
        if (replaced) await tx.delete(sessions).where(eq(sessions.secretHash, replaced));
        await insertSession(tx, userId, digest, userAgent);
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
          .where(and(isLive(digest), eq(users.status, 'active')));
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

  async list(userId: string, current: TokenDigest, signal: AbortSignal) {
    const isCurrent = sql<boolean>`${eq(sessions.secretHash, current)}`;
    return this.translated('list sessions', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .select({
            id: sessions.id,
            createdAt: sessions.createdAt,
            lastUsedAt: sessions.lastUsedAt,
            expiresAt: sessions.expiresAt,
            userAgent: sessions.userAgent,
            current: isCurrent,
          })
          .from(sessions)
          .where(and(eq(sessions.userId, userId), live))
          // The current one first, so the limit never cuts it off.
          .orderBy(desc(isCurrent), desc(sessions.lastUsedAt), sessions.id)
          .limit(100),
      ),
    );
  }

  async removeOne(userId: string, current: TokenDigest, id: string, signal: AbortSignal) {
    return this.translated('remove one session', () =>
      this.database.transaction(signal, async (tx) => {
        if (!(await lockAccount(tx, userId, current))) return 'session_ended';
        const [removed] = await tx
          .delete(sessions)
          .where(and(eq(sessions.id, id), eq(sessions.userId, userId), live))
          .returning({ digest: sessions.secretHash });
        if (!removed) return 'not_found';
        return removed.digest.equals(current) ? 'removed_current' : 'removed';
      }),
    );
  }

  async removeOthers(userId: string, current: TokenDigest, signal: AbortSignal): Promise<boolean> {
    return this.translated('remove other sessions', () =>
      this.database.transaction(signal, async (tx) => {
        if (!(await lockAccount(tx, userId, current))) return false;
        await tx
          .delete(sessions)
          .where(and(eq(sessions.userId, userId), ne(sessions.secretHash, current)));
        return true;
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
