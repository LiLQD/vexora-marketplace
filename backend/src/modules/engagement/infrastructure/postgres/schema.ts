import { pgSchema, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';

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
});
