import type { Vnd } from '../../../shared/money/vnd.js';

/**
 * - pending: the buyer can pay.
 * - failed: the provider said that no money comes. The buyer can start another payment.
 * - received: the money is here, but the order does not know it yet.
 * - paid: the order is confirmed.
 * - refund_due: the money is here, but cannot pay for the order, so it must go back.
 */
export type PaymentStatus = 'pending' | 'failed' | 'received' | 'paid' | 'refund_due';

export type Payment = {
  id: string;
  orderId: string;
  /** What the buyer has to pay. */
  amount: Vnd;
  status: PaymentStatus;
  /** What arrived. Null until something did. */
  receivedAmount: Vnd | null;
  createdAt: Date;
};

/** What the provider says about a payment. */
export type Report = {
  paymentId: string;
  /** The provider's own name for the money. One transaction never pays twice. */
  transactionId: string;
  outcome: 'succeeded' | 'failed';
  amount: Vnd;
};

/** Implemented by an adapter for each provider. */
export interface PaymentProvider {
  /** Throws an AppError for anything that the provider did not send just now. */
  read(body: Uint8Array, signature: string | undefined): Report;
}

/** Implemented by order. */
export interface Orders {
  find(
    buyerId: string,
    orderId: string,
    signal: AbortSignal,
  ): Promise<{ id: string; total: Vnd; isPayable: boolean }>;
  /** Can be repeated. */
  confirm(orderId: string, signal: AbortSignal): Promise<'confirmed' | 'cancelled'>;
}

/** An aborted signal must leave no later effect. */
export interface PaymentRepository {
  findByKey(buyerId: string, key: string, signal: AbortSignal): Promise<Payment | undefined>;
  /**
   * Starts a payment, unless the order has one that is open or that already brought
   * the money. Then it returns that one.
   */
  start(
    buyerId: string,
    key: string,
    order: { id: string; total: Vnd },
    signal: AbortSignal,
  ): Promise<Payment>;
  find(buyerId: string, paymentId: string, signal: AbortSignal): Promise<Payment | undefined>;
  /**
   * Records what the provider said, once. Money that cannot pay for the order becomes
   * 'refund_due'. Returns undefined for an unknown payment.
   */
  record(
    report: Report,
    signal: AbortSignal,
  ): Promise<Payment | 'transaction_conflict' | undefined>;
  /** Records what became of money that was 'received'. Does nothing to other payments. */
  settle(paymentId: string, to: 'paid' | 'refund_due', signal: AbortSignal): Promise<void>;
  /** Payments that are still 'received', the oldest first. */
  findUnsettled(limit: number, signal: AbortSignal): Promise<Payment[]>;
}
