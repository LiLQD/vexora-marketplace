import type { OnModuleInit } from '@nestjs/common';
import { and, eq, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import { DatabaseError } from 'pg';
import {
  driverError,
  translateDatabaseError,
} from '../../../../shared/database/database.errors.js';
import type { Database } from '../../../../shared/database/database.js';
import { AppError } from '../../../../shared/errors/app-error.js';
import type { ProfileRepository, PublicNameRepository } from '../../domain/display-name.js';
import type { Role } from '../../domain/role.js';
import type { Account, ActiveUserRepository, User, UserRepository } from '../../domain/user.js';
import { userRoles, users } from './schema.js';

const UNAVAILABLE = 'Accounts are temporarily unavailable';

/** Every column of a User; never the password hash. */
export const publicUser = {
  id: users.id,
  email: users.email,
  displayName: users.displayName,
  status: users.status,
  // user_roles has no id column, so this works even where Drizzle leaves out table names.
  roles: sql<Role[]>`ARRAY(
    SELECT granted.role FROM ${userRoles} AS granted
    WHERE granted.user_id = ${users.id} ORDER BY granted.role
  )`,
  createdAt: users.createdAt,
};

/** The unique constraint decides who gets an address, whatever was checked before. */
export function isEmailTaken(error: unknown): boolean {
  const cause = driverError(error);
  return cause instanceof DatabaseError && cause.constraint === 'iam_users_email_key';
}

export class PostgresUserRepository
  implements
    UserRepository,
    ActiveUserRepository,
    PublicNameRepository,
    ProfileRepository,
    OnModuleInit
{
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(users).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('IAM schema unavailable; run make migrate', { cause });
    }
  }

  async create(email: string): Promise<User> {
    try {
      const [user] = await this.database.orm.insert(users).values({ email }).returning(publicUser);
      return user!;
    } catch (error) {
      if (isEmailTaken(error)) {
        const message = 'An account with this email already exists';
        throw new AppError('conflict', 'email_exists', message, { cause: driverError(error) });
      }
      const message = 'Registration is temporarily unavailable';
      throw translateDatabaseError(error, 'insert IAM user', message);
    }
  }

  async findByEmail(email: string, signal: AbortSignal): Promise<Account | undefined> {
    return this.find(eq(users.email, email), signal);
  }

  async findById(id: string, signal: AbortSignal): Promise<Account | undefined> {
    return this.find(eq(users.id, id), signal);
  }

  async findActive(ids: readonly string[], signal: AbortSignal): Promise<string[]> {
    try {
      const found = await this.database.transaction(signal, (tx) =>
        tx
          .select({ id: users.id })
          .from(users)
          .where(and(inArray(users.id, [...ids]), eq(users.status, 'active'))),
      );
      return found.map(({ id }) => id);
    } catch (error) {
      throw translateDatabaseError(error, 'find active IAM users', UNAVAILABLE);
    }
  }

  async findNames(ids: readonly string[], signal: AbortSignal) {
    try {
      return await this.database.transaction(signal, (tx) =>
        tx
          .select({ id: users.id, name: sql<string>`${users.displayName}` })
          .from(users)
          .where(
            and(
              inArray(users.id, [...ids]),
              eq(users.status, 'active'),
              isNotNull(users.displayName),
            ),
          ),
      );
    } catch (error) {
      throw translateDatabaseError(error, 'find names of IAM users', UNAVAILABLE);
    }
  }

  async setDisplayName(
    userId: string,
    displayName: string | null,
    signal: AbortSignal,
  ): Promise<User | undefined> {
    try {
      const [user] = await this.database.transaction(signal, (tx) =>
        tx
          .update(users)
          .set({ displayName, updatedAt: sql`clock_timestamp()` })
          .where(and(eq(users.id, userId), eq(users.status, 'active')))
          .returning(publicUser),
      );
      return user;
    } catch (error) {
      throw translateDatabaseError(error, 'set display name', UNAVAILABLE);
    }
  }

  private async find(condition: SQL, signal: AbortSignal): Promise<Account | undefined> {
    try {
      const [found] = await this.database.transaction(signal, (tx) =>
        tx
          .select({ user: publicUser, passwordHash: users.passwordHash })
          .from(users)
          .where(condition),
      );
      return found;
    } catch (error) {
      throw translateDatabaseError(error, 'find IAM user', UNAVAILABLE);
    }
  }
}
