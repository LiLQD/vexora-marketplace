import { integer, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { vndColumn } from '../../../../shared/database/vnd-column.js';
import type { CancelReason } from '../../domain/order.js';
import type { OrderState, RefundReason } from '../../domain/order-status.js';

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
  expiresAt: timestamp('expires_at', { withTimezone: true, precision: 3 }),
  cancelReason: text('cancel_reason').$type<CancelReason>(),
  refundReason: text('refund_reason').$type<RefundReason>(),
  /** Null for a cancelled or refunded order whose stock may still be held. */
  stockReleasedAt: timestamp('stock_released_at', { withTimezone: true }),
  completesAt: timestamp('completes_at', { withTimezone: true, precision: 3 }),
  /** Null for a shipped order whose items may still count as stock. */
  stockShippedAt: timestamp('stock_shipped_at', { withTimezone: true }),
  /** Null for a completed order whose seller may not have the money yet. */
  sellerCreditedAt: timestamp('seller_credited_at', { withTimezone: true }),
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
