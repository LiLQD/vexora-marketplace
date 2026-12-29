import { pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { vndColumn } from '../../../../shared/database/vnd-column.js';
import type { EntryKind, WithdrawalStatus } from '../../domain/wallet.js';
import type { PaymentStatus, Requester } from '../../domain/payment.js';

// Describes migrations/payments for typed queries; the SQL files define the schema.
const schema = pgSchema('payments');

export const payments = schema.table('payments', {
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

export const wallets = schema.table('wallets', {
  /** A shop in the vendor module, without a foreign key. */
  shopId: uuid('shop_id').primaryKey(),
  /** Always the sum of the entries. Both change in one transaction. */
  balance: vndColumn('balance').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const withdrawals = schema.table('withdrawals', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  amount: vndColumn('amount').notNull(),
  bankName: text('bank_name').notNull(),
  accountNumber: text('account_number').notNull(),
  accountName: text('account_name').notNull(),
  status: text('status').$type<WithdrawalStatus>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

/** Rows are only ever added. */
export const walletEntries = schema.table('wallet_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  shopId: uuid('shop_id').notNull(),
  kind: text('kind').$type<EntryKind>().notNull(),
  amount: vndColumn('amount').notNull(),
  /** An order in the order module, without a foreign key. */
  orderId: uuid('order_id'),
  withdrawalId: uuid('withdrawal_id'),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
});
