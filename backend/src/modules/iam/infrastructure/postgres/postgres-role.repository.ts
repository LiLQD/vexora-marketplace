import type { OnModuleInit } from '@nestjs/common';
import { and, eq, ne, notInArray, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import type { Role, RoleChange, RoleChangeOutcome, RoleRepository } from '../../domain/role.js';
import { lockAccount } from './postgres-session.repository.js';
import { auditEvents, userRoles, users } from './schema.js';

const now = sql`clock_timestamp()`;
// Any fixed number works, as long as nothing else in this database uses it.
const ROLE_CHANGES = 7_301_001;

export class PostgresRoleRepository implements RoleRepository, OnModuleInit {
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(userRoles).limit(0);
      await this.database.orm.select().from(auditEvents).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('IAM schema unavailable; run make migrate', { cause });
    }
  }

  async change(change: RoleChange, signal: AbortSignal): Promise<RoleChangeOutcome> {
    const { actorId, checkedHash, currentSession, targetId, roles, requestId } = change;
    return this.translated('change roles', () =>
      this.database.transaction(signal, async (tx) => {
        await takeTurns(tx);
        const actor = await lockAccount(tx, actorId, currentSession);
        if (actor?.passwordHash !== checkedHash) return 'session_ended';
        if (!(await rolesOf(tx, actorId)).includes('admin')) return 'not_admin';

        const [target] = await tx
          .select({ status: users.status })
          .from(users)
          .where(eq(users.id, targetId))
          .for('update');
        if (!target) return 'user_not_found';
        const before = await rolesOf(tx, targetId);
        const added = roles.filter((role) => !before.includes(role));
        const removed = before.filter((role) => !roles.includes(role));
        if (added.length > 0 && target.status !== 'active') return 'user_not_verified';
        if (removed.includes('admin') && !(await hasActiveAdmin(tx, targetId))) return 'last_admin';
        if (added.length === 0 && removed.length === 0) return 'done';

        await tx
          .delete(userRoles)
          .where(and(eq(userRoles.userId, targetId), notInArray(userRoles.role, [...roles])));
        await grant(tx, targetId, added);
        await tx.insert(auditEvents).values({
          occurredAt: now,
          action: 'roles_changed',
          actorId,
          targetId,
          details: { before, after: roles },
          requestId,
        });
        return 'done';
      }),
    );
  }

  async grantFirstAdmin(email: string, signal: AbortSignal) {
    return this.translated('grant first admin', () =>
      this.database.transaction(signal, async (tx) => {
        await takeTurns(tx);
        if (await hasActiveAdmin(tx)) return 'admin_exists';
        const [user] = await tx
          .select({ id: users.id, status: users.status })
          .from(users)
          .where(eq(users.email, email))
          .for('update');
        if (!user) return 'user_not_found';
        if (user.status !== 'active') return 'user_not_verified';
        await grant(tx, user.id, ['admin']);
        await tx.insert(auditEvents).values({
          occurredAt: now,
          action: 'first_admin_granted',
          targetId: user.id,
          details: { before: [], after: ['admin'] },
        });
        return 'done';
      }),
    );
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateDatabaseError(error, operation, 'Roles are temporarily unavailable');
    }
  }
}

/**
 * Role changes run one at a time until they commit. Rules about all admins, such
 * as keeping the last one, cannot be protected by locking single rows.
 */
async function takeTurns(tx: Transaction): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${ROLE_CHANGES})`);
}

async function rolesOf(tx: Transaction, userId: string): Promise<Role[]> {
  const rows = await tx
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(eq(userRoles.userId, userId));
  return rows.map(({ role }) => role);
}

async function hasActiveAdmin(tx: Transaction, exceptUserId?: string): Promise<boolean> {
  const found = await tx
    .select({ userId: userRoles.userId })
    .from(userRoles)
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(
      and(
        eq(userRoles.role, 'admin'),
        eq(users.status, 'active'),
        exceptUserId === undefined ? undefined : ne(users.id, exceptUserId),
      ),
    )
    .limit(1);
  return found.length === 1;
}

async function grant(tx: Transaction, userId: string, roles: Role[]): Promise<void> {
  if (roles.length === 0) return;
  await tx.insert(userRoles).values(roles.map((role) => ({ userId, role, grantedAt: now })));
}
