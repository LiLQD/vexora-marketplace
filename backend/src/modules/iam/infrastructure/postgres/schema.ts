import { customType, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Describes migrations/iam for typed queries; the SQL files define the schema.
const iam = pgSchema('iam');
const instant = (name: string) => timestamp(name, { withTimezone: true });
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

export const users = iam.table('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  /** Null until the email is verified. */
  passwordHash: text('password_hash'),
  status: text('status').notNull().default('pending_verification'),
  emailVerifiedAt: instant('email_verified_at'),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
});

/** One current token per user; a resend replaces the row. */
const emailTokenColumns = () => ({
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: bytea('token_hash').notNull().unique(),
  createdAt: instant('created_at').notNull(),
  expiresAt: instant('expires_at').notNull(),
  consumedAt: instant('consumed_at'),
  deliveryState: text('delivery_state', { enum: ['sending', 'sent', 'failed'] }).notNull(),
});

export const emailVerifications = iam.table('email_verifications', emailTokenColumns());
export const passwordResets = iam.table('password_resets', emailTokenColumns());
export type EmailTokenTable = typeof emailVerifications | typeof passwordResets;

export const emailChanges = iam.table('email_changes', {
  ...emailTokenColumns(),
  newEmail: text('new_email').notNull(),
});

export const sessions = iam.table('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  secretHash: bytea('secret_hash').notNull().unique(),
  userAgent: text('user_agent'),
  createdAt: instant('created_at').notNull(),
  lastUsedAt: instant('last_used_at').notNull(),
  /** The absolute limit; the idle limit is counted from lastUsedAt. */
  expiresAt: instant('expires_at').notNull(),
});
