import type { OnModuleInit } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import {
  driverError,
  translateDatabaseError,
  violatesConstraint,
} from '../../../../shared/database/database.errors.js';
import type { Database, Transaction } from '../../../../shared/database/database.js';
import { AppError } from '../../../../shared/errors/app-error.js';
import type { Vnd } from '../../../../shared/money/vnd.js';
import type { Payment, PaymentRepository, PaymentStatus, Report } from '../../domain/payment.js';
import { payments } from './schema.js';

const now = sql`statement_timestamp()`;
const columns = {
  id: payments.id,
  orderId: payments.orderId,
  amount: payments.amount,
  status: payments.status,
  receivedAmount: payments.receivedAmount,
  createdAt: payments.createdAt,
};

export class PostgresPaymentRepository implements PaymentRepository, OnModuleInit {
  constructor(private readonly database: Database) {}

  /** Stops startup when migrations have not been applied. */
  async onModuleInit(): Promise<void> {
    try {
      await this.database.orm.select().from(payments).limit(0);
    } catch (error) {
      const cause = driverError(error);
      throw new Error('Payment schema unavailable; run make migrate', { cause });
    }
  }

  async findByKey(buyerId: string, key: string, signal: AbortSignal) {
    return this.translated('find payment by key', () =>
      this.database.transaction(signal, (tx) => byKey(tx, buyerId, key)),
    );
  }

  async start(
    buyerId: string,
    key: string,
    order: { id: string; total: Vnd },
    signal: AbortSignal,
  ): Promise<Payment> {
    return this.translated('start payment', () =>
      this.database.transaction(signal, async (tx) => {
        const useful: PaymentStatus[] = ['pending', 'received', 'paid'];
        const all = await lockPaymentsOf(tx, order.id);
        const current = all.find(({ payment }) => useful.includes(payment.status))?.payment;
        if (current) return current;
        const [started] = await tx
          .insert(payments)
          .values({
            buyerId,
            orderId: order.id,
            idempotencyKey: key,
            amount: order.total,
            status: 'pending',
            createdAt: now,
            updatedAt: now,
          })
          // Waits for a simultaneous request with the same key or for the same order.
          .onConflictDoNothing()
          .returning(columns);
        if (started) return started;
        const [open] = await tx
          .select(columns)
          .from(payments)
          .where(and(eq(payments.orderId, order.id), eq(payments.status, 'pending')));
        const found = open ?? (await byKey(tx, buyerId, key));
        // The other payment ended in this very moment, or the key went to another order.
        if (found?.orderId !== order.id) {
          const message = 'Another payment was started at the same time; retry';
          throw new AppError('conflict', 'payment_conflict', message);
        }
        return found;
      }),
    );
  }

  async find(buyerId: string, paymentId: string, signal: AbortSignal) {
    return this.translated('find payment', () =>
      this.database.transaction(signal, async (tx): Promise<Payment | undefined> => {
        const [found] = await tx
          .select(columns)
          .from(payments)
          .where(and(eq(payments.id, paymentId), eq(payments.buyerId, buyerId)));
        return found;
      }),
    );
  }

  async record({ paymentId, transactionId, outcome, amount }: Report, signal: AbortSignal) {
    try {
      return await this.translated('record payment', () =>
        this.database.transaction(signal, async (tx) => {
          const [known] = await tx
            .select({ orderId: payments.orderId })
            .from(payments)
            .where(eq(payments.id, paymentId));
          if (!known) return undefined;
          // All of them: whether this money is needed depends on the others.
          const all = await lockPaymentsOf(tx, known.orderId);
          const own = all.find(({ payment }) => payment.id === paymentId)!;
          const { payment, transactionId: earlier } = own;
          const change = async (values: Partial<typeof payments.$inferInsert>) => {
            const [changed] = await tx
              .update(payments)
              .set({ ...values, updatedAt: now })
              .where(eq(payments.id, paymentId))
              .returning(columns);
            return changed!;
          };
          if (outcome === 'failed') {
            // A late message about a failure does not undo money that arrived.
            return payment.status === 'pending' ? change({ status: 'failed' }) : payment;
          }
          if (earlier !== null) {
            return earlier === transactionId && payment.receivedAmount === amount
              ? payment
              : ('transaction_conflict' as const);
          }
          const isTaken = all.some(({ payment: { status } }) =>
            ['received', 'paid'].includes(status),
          );
          const status = isTaken || amount !== payment.amount ? 'refund_due' : 'received';
          return change({ status, transactionId, receivedAmount: amount });
        }),
      );
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if (violatesConstraint(cause, 'payments_payments_transaction')) return 'transaction_conflict';
      throw error;
    }
  }

  async settle(paymentId: string, to: 'paid' | 'refund_due', signal: AbortSignal) {
    await this.translated('settle payment', () =>
      this.database.transaction(signal, (tx) =>
        tx
          .update(payments)
          .set({ status: to, updatedAt: now })
          .where(and(eq(payments.id, paymentId), eq(payments.status, 'received'))),
      ),
    );
  }

  async findUnsettled(limit: number, signal: AbortSignal) {
    return this.translated('find unsettled payments', () =>
      this.database.transaction(signal, (tx): Promise<Payment[]> =>
        tx
          .select(columns)
          .from(payments)
          // Written out rather than sent as a parameter, so that the partial index always matches.
          .where(sql`${payments.status} = 'received'`)
          .orderBy(payments.updatedAt)
          .limit(limit),
      ),
    );
  }

  private async translated<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw translateDatabaseError(error, operation, 'Payments are temporarily unavailable');
    }
  }
}

async function byKey(tx: Transaction, buyerId: string, key: string): Promise<Payment | undefined> {
  const [found] = await tx
    .select(columns)
    .from(payments)
    .where(and(eq(payments.buyerId, buyerId), eq(payments.idempotencyKey, key)));
  return found;
}

/** Always in the same order, so that operations wait for each other but never in a circle. */
async function lockPaymentsOf(tx: Transaction, orderId: string) {
  return tx
    .select({ payment: columns, transactionId: payments.transactionId })
    .from(payments)
    .where(eq(payments.orderId, orderId))
    .orderBy(payments.id)
    .for('update');
}
