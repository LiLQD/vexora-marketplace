import type { OrderRepository } from '../domain/order.js';

/** For other modules: what a buyer received. A completed order never changes again. */
export class CompletedPurchases {
  constructor(private readonly orders: Pick<OrderRepository, 'hasCompleted'>) {}

  /** Whether a completed order of this buyer contains the product. */
  async include(buyerId: string, productId: string, signal: AbortSignal): Promise<boolean> {
    return this.orders.hasCompleted(buyerId, productId, signal);
  }
}
