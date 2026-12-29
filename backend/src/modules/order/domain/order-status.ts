/** What a buyer can see. */
export const ORDER_STATUSES = [
  'pending_payment',
  'confirmed',
  'packing',
  'shipping',
  'delivered',
  'completed',
  'cancelled',
  'refunded',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** What the shop can see. An order that was never paid is none of its business. */
export const SHOP_STATUSES = [
  'confirmed',
  'packing',
  'shipping',
  'delivered',
  'completed',
  'refunded',
] as const satisfies readonly OrderStatus[];
export type ShopStatus = (typeof SHOP_STATUSES)[number];
export const isPaid = (state: OrderState): state is ShopStatus =>
  SHOP_STATUSES.some((known) => known === state);

/** What a seller reports about an order, in this order. */
export const FULFILMENT_STEPS = [
  'packing',
  'shipping',
  'delivered',
] as const satisfies readonly ShopStatus[];

/**
 * An order is 'placing' until its stock is held. It is 'abandoned' when that failed,
 * until it is deleted. Neither counts as an order for anyone outside checkout.
 */
export type OrderState = OrderStatus | 'placing' | 'abandoned';

const NEXT: Record<OrderState, readonly OrderState[]> = {
  placing: ['pending_payment', 'abandoned'],
  abandoned: [],
  pending_payment: ['confirmed', 'cancelled'],
  // Paid from here on, so ending the order early means giving the money back.
  confirmed: ['packing', 'refunded'],
  packing: ['shipping', 'refunded'],
  shipping: ['delivered'],
  delivered: ['completed'],
  completed: [],
  cancelled: [],
  refunded: [],
};

export type RefundReason = 'buyer' | 'seller';
/** Buyers can change their mind until the seller starts to work. */
const REFUNDABLE: Record<RefundReason, readonly OrderState[]> = {
  buyer: ['confirmed'],
  seller: ['confirmed', 'packing'],
};
export const canRefund = (state: OrderState, reason: RefundReason): boolean =>
  REFUNDABLE[reason].includes(state) && canMove(state, 'refunded');

export const canMove = (from: OrderState, to: OrderState): boolean => NEXT[from].includes(to);

export const isPlaced = (state: OrderState): state is OrderStatus =>
  state !== 'placing' && state !== 'abandoned';
