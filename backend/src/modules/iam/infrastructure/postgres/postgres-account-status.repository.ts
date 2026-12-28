import { eq, sql } from 'drizzle-orm';
import { translateDatabaseError } from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import type {
  AccountStatusRepository,
  Deactivation,
  StatusChange,
} from '../../domain/account-status.js';
import type { Role } from '../../domain/role.js';
import { hasActiveAdmin, lockAdmin, rolesOf, takeTurns } from './postgres-role.repository.js';
import { lockAccount } from './postgres-session.repository.js';
import { auditEvents, emailChanges, passwordResets, sessions, userRoles, users } from './schema.js';

const now = sql`clock_timestamp()`;

export class PostgresAccountStatusRepository implements AccountStatusRepository {
  constructor(private readonly database: Database) {}

  async deactivate(deactivation: Deactivation, signal: AbortSignal) {
    const { userId, checkedHash, currentSession, requestId } = deactivation;
    return this.translated('deactivate account', () =>
      this.database.transaction(signal, async (tx) => {
        // Also for ordinary users: they may be becoming the only admin right now.
        await takeTurns(tx);
        const account = await lockAccount(tx, userId, currentSession);
        if (account?.passwordHash !== checkedHash) return 'session_ended';
        const roles = await rolesOf(tx, userId);
        if (roles.includes('admin') && !(await hasActiveAdmin(tx, userId))) return 'last_admin';
        await setStatus(tx, userId, 'deactivated');
        await tx.insert(auditEvents).values({
          occurredAt: now,
          action: 'account_deactivated',
          actorId: userId,
          targetId: userId,
          details: { before: 'active', after: 'deactivated', removedRoles: roles },
          requestId,
        });
        return 'done';
      }),
    );
  }

  async change(change: StatusChange, signal: AbortSignal) {
    const { actorId, targetId, status, reason, requestId } = change;
    return this.translated('change account status', () =>
      this.database.transaction(signal, async (tx) => {
        await takeTurns(tx);
        const refusal = await lockAdmin(tx, change);
        if (refusal) return refusal;
        const [target] = await tx
          .select({ email: users.email, status: users.status })
          .from(users)
          .where(eq(users.id, targetId))
          .for('update');
        if (!target) return 'user_not_found';
        if (target.status === 'pending_verification') return 'user_not_verified';
        const { email, status: before } = target;
        if (before === status) return { email, changed: false };

        const removedRoles: Role[] = status === 'active' ? [] : await rolesOf(tx, targetId);
        await setStatus(tx, targetId, status);
        await tx.insert(auditEvents).values({
          occurredAt: now,
          action: 'status_changed',
          actorId,
          targetId,
          details: { before, after: status, reason, removedRoles },
          requestId,
        });
        return { email, changed: true };
      }),
    );
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, 'Accounts are temporarily unavailable');
    }
  }
}

/** Expects a locked user row. An account that is not active keeps nothing that gives access. */
async function setStatus(tx: Transaction, userId: string, status: string): Promise<void> {
  await tx.update(users).set({ status, updatedAt: now }).where(eq(users.id, userId));
  if (status === 'active') return;
  for (const table of [sessions, passwordResets, emailChanges, userRoles]) {
    await tx.delete(table).where(eq(table.userId, userId));
  }
}
