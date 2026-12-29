import { pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { vndColumn } from '../../../../shared/database/vnd-column.js';
import type { PaymentStatus, Requester } from '../../domain/payment.js';

// Describes migrations/payments for typed queries; the SQL files define the schema.
export const payments = pgSchema('payments').table('payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** An order in the order module, without a foreign key. */
  orderId: uuid('order_id').notNull(),
  /** A user in the iam module, without a foreign key. */
  buyerId: uuid('buyer_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  amount: vndColumn('amount').notNull(),
  status: text('status').$type<PaymentStatus>().notNull(),
  transactionId: text('transaction_id'),
  receivedAmount: vndColumn('received_amount'),
  refundBy: text('refund_by').$type<Requester>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});
