import { integer, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { SHOP_STATUSES } from '../../domain/shop.js';
import { DECISIONS } from '../../domain/shop-review.js';
import { SETTABLE_STATUSES } from '../../domain/shop-status.js';

// Describes migrations/vendor for typed queries; the SQL files define the schema.
const vendor = pgSchema('vendor');
const instant = (name: string) => timestamp(name, { withTimezone: true });

export const shops = vendor.table('shops', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** A user in the iam module, without a foreign key. */
  ownerId: uuid('owner_id').notNull(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  description: text('description').notNull(),
  status: text('status', { enum: SHOP_STATUSES }).notNull().default('pending'),
  rejectionReason: text('rejection_reason'),
  suspensionReason: text('suspension_reason'),
  approvedAt: instant('approved_at'),
  version: integer('version').notNull().default(1),
  submittedAt: timestamp('submitted_at', { withTimezone: true, precision: 3 }).notNull(),
  createdAt: instant('created_at').notNull(),
  updatedAt: instant('updated_at').notNull(),
});

/** Rows are only ever added. */
export const shopReviews = vendor.table(
  'shop_reviews',
  {
    shopId: uuid('shop_id')
      .notNull()
      .references(() => shops.id),
    version: integer('version').notNull(),
    reviewerId: uuid('reviewer_id').notNull(),
    decision: text('decision', { enum: DECISIONS }).notNull(),
    reason: text('reason'),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description').notNull(),
    reviewedAt: instant('reviewed_at').notNull(),
    requestId: text('request_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.shopId, table.version] })],
);

/** Suspensions and restorations. Rows are only ever added. */
export const shopStatusChanges = vendor.table('shop_status_changes', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id')
    .notNull()
    .references(() => shops.id),
  actorId: uuid('actor_id').notNull(),
  status: text('status', { enum: SETTABLE_STATUSES }).notNull(),
  reason: text('reason').notNull(),
  version: integer('version').notNull(),
  description: text('description').notNull(),
  changedAt: instant('changed_at').notNull(),
  requestId: text('request_id').notNull(),
});
