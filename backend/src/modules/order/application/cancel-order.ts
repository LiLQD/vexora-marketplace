import { AppError } from '../../../shared/errors/app-error.js';
import type { Stock } from '../domain/checkout.js';
import type { Order, OrderRepository } from '../domain/order.js';
import { returnStock } from './return-stock.js';
import type { ViewOrders } from './view-orders.js';

/** Buyers cancel their own orders until they are paid. */
export class CancelOrder {
  constructor(
    private readonly orders: Pick<OrderRepository, 'cancel' | 'markStockReleased'>,
    private readonly views: Pick<ViewOrders, 'find'>,
    private readonly stock: Pick<Stock, 'release'>,
  ) {}

  /** Can be repeated. If the stock cannot be released now, the cleanup does it. */
  async cancel(buyerId: string, orderId: string, signal: AbortSignal): Promise<Order> {
    const { id } = await this.views.find(buyerId, orderId, signal);
    // The state is checked again under a lock, so the order cannot be paid at the same time.
    if ((await this.orders.cancel(id, 'buyer', signal)) !== 'cancelled') {
      const message = 'Only an unpaid order can be cancelled';
      throw new AppError('conflict', 'order_not_cancellable', message);
    }
    await returnStock(this.orders, this.stock, id, signal);
    return this.views.find(buyerId, id, signal);
  }
}
