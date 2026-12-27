import { pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Describes migrations/iam for typed queries; the SQL files define the schema.
const iam = pgSchema('iam');
const instant = (name: string) => timestamp(name, { withTimezone: true });

export const users = iam.table('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  status: text('status').notNull().default('pending_verification'),
  emailVerifiedAt: instant('email_verified_at'),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
});
