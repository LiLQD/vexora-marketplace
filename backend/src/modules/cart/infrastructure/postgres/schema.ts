import { integer, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Describes migrations/cart for typed queries; the SQL files define the schema.
const cart = pgSchema('cart');

export const carts = cart.table('carts', {
  /** A user in the iam module, without a foreign key. */
  userId: uuid('user_id').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});

export const items = cart.table(
  'items',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => carts.userId),
    /** A product in the catalog module, without a foreign key. */
    productId: uuid('product_id').notNull(),
    name: text('name').notNull(),
    quantity: integer('quantity').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.productId] })],
);
