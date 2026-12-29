import type { Stock } from '../domain/checkout.js';
import type { OrderRepository } from '../domain/order.js';

/** Takes the items of a shipped order out of the stock. The order remembers it, so that a failure is repaired. */
export async function shipStock(
  orders: Pick<OrderRepository, 'markStockShipped'>,
  stock: Pick<Stock, 'ship'>,
  orderId: string,
  signal: AbortSignal,
): Promise<void> {
  const outcome = await stock.ship(orderId, signal);
  if (outcome !== 'shipped') throw new Error('a shipped order had no reserved stock');
  await orders.markStockShipped(orderId, signal);
}
