import type { Stock } from '../domain/checkout.js';
import type { OrderRepository } from '../domain/order.js';

/**
 * Removes an abandoned order. Stock first: the order must not disappear while
 * something may be held for it. Releasing also refuses a reservation that arrives later.
 */
export async function discardOrder(
  orders: Pick<OrderRepository, 'deleteAbandoned'>,
  stock: Pick<Stock, 'release'>,
  orderId: string,
  signal: AbortSignal,
): Promise<void> {
  await stock.release(orderId, signal);
  await orders.deleteAbandoned(orderId, signal);
}

/** Gives back what a cancelled or refunded order holds. The order remembers it, so that a failure is repaired. */
export async function returnStock(
  orders: Pick<OrderRepository, 'markStockReleased'>,
  stock: Pick<Stock, 'release'>,
  orderId: string,
  signal: AbortSignal,
): Promise<void> {
  const outcome = await stock.release(orderId, signal);
  if (outcome !== 'released') throw new Error('an order that ended was shipped');
  await orders.markStockReleased(orderId, signal);
}
