import { pgSchema, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { REVIEW_STATUSES } from '../../domain/moderation.js';

// Describes migrations/engagement for typed queries; the SQL files define the schema.
const engagement = pgSchema('engagement');

export const reviews = engagement.table('reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** A user in the iam module, without a foreign key. */
  buyerId: uuid('buyer_id').notNull(),
  /** A product in the catalog module, without a foreign key. */
  productId: uuid('product_id').notNull(),
  rating: smallint('rating').notNull(),
  text: text('text').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull(),
  reply: text('reply'),
  repliedAt: timestamp('replied_at', { withTimezone: true, precision: 3 }),
  replyUpdatedAt: timestamp('reply_updated_at', { withTimezone: true, precision: 3 }),
  hiddenAt: timestamp('hidden_at', { withTimezone: true, precision: 3 }),
  hiddenReason: text('hidden_reason'),
});

/** Outlives the review, so it has no foreign key to it. */
export const reviewStatusChanges = engagement.table('review_status_changes', {
  id: uuid('id').primaryKey().defaultRandom(),
  reviewId: uuid('review_id').notNull(),
  buyerId: uuid('buyer_id').notNull(),
  productId: uuid('product_id').notNull(),
  /** A user in the iam module, without a foreign key. */
  actorId: uuid('actor_id').notNull(),
  status: text('status', { enum: REVIEW_STATUSES }).notNull(),
  reason: text('reason').notNull(),
  rating: smallint('rating').notNull(),
  text: text('text').notNull(),
  reply: text('reply'),
  changedAt: timestamp('changed_at', { withTimezone: true, precision: 3 }).notNull(),
  requestId: text('request_id').notNull(),
});
