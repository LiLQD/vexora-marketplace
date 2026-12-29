import { AppError } from '../../../shared/errors/app-error.js';
import type { Order, OrderRepository } from '../domain/order.js';
import type { ViewOrders } from './view-orders.js';

/** Buyers confirm that their order arrived, which completes it. */
export class ConfirmReceipt {
  constructor(
    private readonly orders: Pick<OrderRepository, 'moveTo'>,
    private readonly views: Pick<ViewOrders, 'find'>,
  ) {}

  /** Can be repeated. The seller may have forgotten to report the delivery, so that is done too. */
  async confirm(buyerId: string, orderId: string, signal: AbortSignal): Promise<Order> {
    const { id } = await this.views.find(buyerId, orderId, signal);
    let state = await this.orders.moveTo(id, 'delivered', signal);
    if (state === 'delivered') state = await this.orders.moveTo(id, 'completed', signal);
    if (state !== 'completed') {
      throw new AppError('conflict', 'order_not_shipped', 'The order has not been shipped');
    }
    return this.views.find(buyerId, id, signal);
  }
}
