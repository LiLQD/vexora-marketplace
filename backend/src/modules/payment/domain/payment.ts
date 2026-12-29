import type { Vnd } from '../../../shared/money/vnd.js';

/**
 * - pending: the buyer can pay.
 * - failed: the provider said that no money comes. The buyer can start another payment.
 * - received: the money is here, but the order does not know it yet.
 * - paid: the order is confirmed.
 * - refunding: someone asked for a refund, and the order has not agreed yet.
 * - refund_due: the money must go back: the order was refunded, or never needed it.
 * - refunded: the provider returned the money.
 */
export type PaymentStatus =
  'pending' | 'failed' | 'received' | 'paid' | 'refunding' | 'refund_due' | 'refunded';

export type Requester = 'buyer' | 'seller';

export type Payment = {
  id: string;
  orderId: string;
  /** What the buyer has to pay. */
  amount: Vnd;
  status: PaymentStatus;
  /** What arrived. Null until something did. */
  receivedAmount: Vnd | null;
  /** Who asked for a refund. Null when nobody did. */
  refundBy: Requester | null;
  createdAt: Date;
};

/** Money that must go back. */
export type Debt = { paymentId: string; transactionId: string; amount: Vnd };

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
  /** Returns the money. Repeating it for the same payment must not return it twice. */
  refund(debt: Debt, signal: AbortSignal): Promise<void>;
}

/** Implemented by order. */
export interface Orders {
  find(
    buyerId: string,
    orderId: string,
    signal: AbortSignal,
  ): Promise<{ id: string; total: Vnd; isPayable: boolean }>;
  /** For the seller of the order, once it is paid. */
  findSold(sellerId: string, orderId: string, signal: AbortSignal): Promise<{ id: string }>;
  /** Can be repeated. */
  confirm(orderId: string, signal: AbortSignal): Promise<'confirmed' | 'closed'>;
  /** Can be repeated. Once refused, the same requester is always refused. */
  refund(orderId: string, by: Requester, signal: AbortSignal): Promise<'refunded' | 'refused'>;
}

export type Unfinished = {
  /** The order does not know of the money yet. */
  received: Payment[];
  /** The order has not agreed to the refund yet. */
  refunding: Payment[];
  owed: Debt[];
};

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
  /**
   * Turns the payment of an order from 'paid' into 'refunding'. Returns the payment
   * as it is then: someone else may have asked first, or the order may not know of
   * the money yet. Returns undefined if nothing was paid for the order.
   */
  requestRefund(orderId: string, by: Requester, signal: AbortSignal): Promise<Payment | undefined>;
  /** Records the answer to that request. Does nothing if another request is waiting. */
  decideRefund(
    paymentId: string,
    by: Requester,
    to: 'refund_due' | 'paid',
    signal: AbortSignal,
  ): Promise<void>;
  /** Records that money in 'refund_due' went back. */
  markRefunded(paymentId: string, signal: AbortSignal): Promise<void>;
  /** Payments that need the cleanup, the oldest first, at most `limit` of each kind. */
  findUnfinished(limit: number, signal: AbortSignal): Promise<Unfinished>;
}
