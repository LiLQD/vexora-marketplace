export type ReservationItem = { productId: string; quantity: number };

export type ReserveOutcome =
  /** Every item is held, now or since an earlier call. */
  | 'reserved'
  /** The order was already released or shipped. */
  | 'order_closed'
  /** The order already holds other items. */
  | 'order_changed'
  /** Nothing is held. Products that are not for sale have nothing available. */
  | { short: { productId: string; available: number }[] };

/**
 * Holds stock for orders. Repeating a call changes nothing more, because the
 * order module cannot know whether a call that failed took effect. An aborted
 * signal must leave no later effect.
 */
export interface ReservationRepository {
  /** Holds all items or none. A product may appear only once. */
  reserve(
    orderId: string,
    items: readonly ReservationItem[],
    signal: AbortSignal,
  ): Promise<ReserveOutcome>;
  /** Gives the items back. An order without a reservation can never get one afterwards. */
  release(orderId: string, signal: AbortSignal): Promise<'released' | 'already_shipped'>;
  /** The items leave the stock. */
  ship(orderId: string, signal: AbortSignal): Promise<'shipped' | 'not_reserved'>;
}
