import { integer, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { vndColumn } from '../../../../shared/database/vnd-column.js';
import type { OrderState } from '../../domain/order-status.js';

// Describes migrations/orders for typed queries; the SQL files define the schema.
const schema = pgSchema('orders');

export const orders = schema.table('orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** A user in the iam module, without a foreign key. */
  buyerId: uuid('buyer_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  status: text('status').$type<OrderState>().notNull(),
  /** A shop in the vendor module, without a foreign key. */
  shopId: uuid('shop_id').notNull(),
  shopName: text('shop_name').notNull(),
  shopSlug: text('shop_slug').notNull(),
  recipientName: text('recipient_name').notNull(),
  recipientPhone: text('recipient_phone').notNull(),
  recipientAddress: text('recipient_address').notNull(),
  total: vndColumn('total').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const items = schema.table(
  'items',
  {
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    /** A product in the catalog module, without a foreign key. */
    productId: uuid('product_id').notNull(),
    position: integer('position').notNull(),
    name: text('name').notNull(),
    price: vndColumn('price').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (table) => [primaryKey({ columns: [table.orderId, table.productId] })],
);
