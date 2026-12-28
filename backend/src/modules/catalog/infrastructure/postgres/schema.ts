import { alias, integer, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { vndColumn } from '../../../../shared/database/vnd-column.js';
import { PRODUCT_STATUSES } from '../../domain/product.js';

// Describes migrations/catalog for typed queries; the SQL files define the schema.
const catalog = pgSchema('catalog');

export const categories = catalog.table('categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

/** Refuses unknown categories in products, and the deletion of used ones. */
export const PRODUCT_CATEGORY_KEY = 'catalog_products_category_fkey';

export const products = catalog.table('products', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** A shop in the vendor module, without a foreign key. */
  shopId: uuid('shop_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  price: vndColumn('price').notNull(),
  categoryId: uuid('category_id').references(() => categories.id),
  status: text('status', { enum: PRODUCT_STATUSES }).notNull().default('draft'),
  /** When it was first published. */
  publishedAt: timestamp('published_at', { withTimezone: true, precision: 3 }),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const stock = catalog.table('stock', {
  productId: uuid('product_id')
    .primaryKey()
    .references(() => products.id),
  /** What the seller has, including what is reserved. */
  quantity: integer('quantity').notNull().default(0),
  reserved: integer('reserved').notNull().default(0),
});

/** For `FOR UPDATE OF`, where PostgreSQL refuses the schema name that Drizzle adds to a table. */
export const lockedStock = alias(stock, 'locked_stock');

export const reservations = catalog.table('reservations', {
  /** An order in the order module, without a foreign key. */
  orderId: uuid('order_id').primaryKey(),
  status: text('status', { enum: ['reserved', 'released', 'shipped'] }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const reservationItems = catalog.table(
  'reservation_items',
  {
    orderId: uuid('order_id')
      .notNull()
      .references(() => reservations.orderId),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    quantity: integer('quantity').notNull(),
  },
  (table) => [primaryKey({ columns: [table.orderId, table.productId] })],
);
