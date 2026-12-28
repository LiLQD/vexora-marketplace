import { pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { vndColumn } from '../../../../shared/database/vnd-column.js';
import { PRODUCT_STATUSES } from '../../domain/product.js';

// Describes migrations/catalog for typed queries; the SQL files define the schema.
const catalog = pgSchema('catalog');

export const products = catalog.table('products', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** A shop in the vendor module, without a foreign key. */
  shopId: uuid('shop_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  price: vndColumn('price').notNull(),
  status: text('status', { enum: PRODUCT_STATUSES }).notNull().default('draft'),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});
