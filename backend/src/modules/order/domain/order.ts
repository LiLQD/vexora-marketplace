import { type Vnd, vnd } from '../../../shared/money/vnd.js';
import type { Position } from '../../../shared/paging/page.js';
import { plainTextProblem, tidyText } from '../../../shared/text/plain-text.js';
import type { OrderState, OrderStatus, RefundReason, ShopStatus } from './order-status.js';

export type OrderItem = { productId: string; name: string; price: Vnd; quantity: number };
export type OrderShop = { id: string; name: string; slug: string };
/** Personal data: it must never be logged. */
export type Recipient = { name: string; phone: string; address: string };

/** How long a buyer may take to pay, while the stock is held. */
export const PAYMENT_MINUTES = 30;
/** After this time nobody waits for an unfinished order any more. */
export const UNFINISHED_MINUTES = 5;
/** How long a buyer may take to confirm the arrival, before the order completes by itself. */
export const CONFIRMATION_DAYS = 7;

export type CancelReason = 'buyer' | 'expired';

/** Everything here is a copy, so later changes to a product or shop do not reach it. */
export type OrderDraft = {
  shop: OrderShop;
  items: OrderItem[];
  total: Vnd;
  recipient: Recipient;
};
export type Order = OrderDraft & {
  id: string;
  status: OrderStatus;
  createdAt: Date;
  /** When the order is cancelled if it is still unpaid. Null while it is unfinished. */
  expiresAt: Date | null;
  /** When a delivered order completes by itself. Null until it is delivered. */
  completesAt: Date | null;
  /** Null unless the order is cancelled. */
  cancelReason: CancelReason | null;
  /** Who asked for the refund. Null unless the order is refunded. */
  refundReason: RefundReason | null;
};
/** An order that may still be unfinished. */
export type SavedOrder = Omit<Order, 'status'> & { status: OrderState };
export type OrderSummary = Omit<Order, 'items' | 'recipient'>;

export const lineTotal = ({ price, quantity }: Pick<OrderItem, 'price' | 'quantity'>): Vnd =>
  vnd(price * quantity);
export const orderTotal = (items: readonly OrderItem[]): Vnd =>
  items.reduce((sum, item) => vnd(sum + lineTotal(item)), vnd(0));

/** Tidies the texts, and writes a phone number in one way: digits only, starting with 0. */
export const cleanRecipient = ({ name, phone, address }: Recipient): Recipient => ({
  name: tidyText(name),
  phone: phone.trim().replaceAll(/[ .-]/g, '').replace(/^\+84/, '0'),
  address: tidyText(address),
});

/** Expects a clean recipient. */
export const recipientProblems = ({ name, phone, address }: Recipient) => ({
  recipient_name: name === '' ? 'is required' : plainTextProblem(name, 100),
  phone: phoneProblem(phone),
  address: address === '' ? 'is required' : plainTextProblem(address, 300, { lineBreaks: true }),
});

function phoneProblem(phone: string): string | undefined {
  if (phone === '') return 'is required';
  return /^0[1-9]\d{8,9}$/.test(phone) ? undefined : 'must be a Vietnamese phone number';
}

/** A completed order whose seller may not have the money yet. */
export type EarnedOrder = { id: string; shopId: string };

export type StaleOrders = {
  /** Unpaid, and their time is up. */
  overdue: string[];
  /** Nobody waits for them any more. */
  unfinished: string[];
  /** Cancelled or refunded, but their stock may still be held. */
  unreleased: string[];
  /** Shipped, but their items may still count as stock. */
  unshipped: string[];
  /** Delivered, and the buyer had enough time to confirm it. */
  unconfirmed: string[];
};

/** An aborted signal must leave no later effect. */
export interface OrderRepository {
  findByKey(buyerId: string, key: string, signal: AbortSignal): Promise<SavedOrder | undefined>;
  /**
   * Saves an order as 'placing'. If the buyer already used the key, returns that
   * order instead, or undefined if it was deleted at the same moment.
   */
  create(
    buyerId: string,
    key: string,
    draft: OrderDraft,
    signal: AbortSignal,
  ): Promise<SavedOrder | undefined>;
  /**
   * Changes the state if canMove() allows it. Returns the state afterwards, or
   * undefined if there is no such order. The time to pay starts with 'pending_payment',
   * and the time to confirm the arrival with 'delivered'.
   */
  moveTo(
    orderId: string,
    to: Exclude<OrderState, 'cancelled' | 'refunded'>,
    signal: AbortSignal,
  ): Promise<OrderState | undefined>;
  /** Like moveTo(). An order that is already cancelled keeps its reason. */
  cancel(
    orderId: string,
    reason: CancelReason,
    signal: AbortSignal,
  ): Promise<OrderState | undefined>;
  /** Like moveTo(), if canRefund() allows it. An order that is already refunded keeps its reason. */
  refund(
    orderId: string,
    reason: RefundReason,
    signal: AbortSignal,
  ): Promise<OrderState | undefined>;
  /** Records that a cancelled or refunded order holds nothing any more. */
  markStockReleased(orderId: string, signal: AbortSignal): Promise<void>;
  /** Records that the items of a shipped order no longer count as stock. */
  markStockShipped(orderId: string, signal: AbortSignal): Promise<void>;
  /** The oldest first. */
  findUncredited(limit: number, signal: AbortSignal): Promise<EarnedOrder[]>;
  /** Records that nothing is left to pay the seller for a completed order. */
  markCredited(orderId: string, signal: AbortSignal): Promise<void>;
  /** The IDs of orders that need the cleanup, the oldest first, at most `limit` of each kind. */
  findStale(limit: number, signal: AbortSignal): Promise<StaleOrders>;
  /** Deletes an abandoned order, which frees its key. Does nothing to other orders. */
  deleteAbandoned(orderId: string, signal: AbortSignal): Promise<void>;
  /** The newest first, starting behind a position. Leaves out unfinished orders. */
  list(
    buyerId: string,
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderSummary[]>;
  /** Leaves out unfinished orders and those of other buyers. */
  find(buyerId: string, orderId: string, signal: AbortSignal): Promise<Order | undefined>;
  /** Whether a completed order of this buyer contains the product. */
  hasCompleted(buyerId: string, productId: string, signal: AbortSignal): Promise<boolean>;
  /** Like list(), for the orders of a shop in one state. */
  listForShop(
    shopId: string,
    status: ShopStatus,
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderSummary[]>;
  /** Leaves out orders that the shop cannot see, and those of other shops. */
  findForShop(shopId: string, orderId: string, signal: AbortSignal): Promise<Order | undefined>;
}
