import type { Vnd } from '../../../shared/money/vnd.js';
import type { OrderRepository } from '../domain/order.js';
import { isPaid } from '../domain/order-status.js';
import type { ViewOrders } from './view-orders.js';

/** For the payment module: what an order costs, and that it was paid. */
export class OrderPayments {
  constructor(
    private readonly orders: Pick<OrderRepository, 'moveTo'>,
    private readonly views: Pick<ViewOrders, 'find'>,
  ) {}

  /** Fails like viewing an order does, when the buyer has no such order. */
  async find(
    buyerId: string,
    orderId: string,
    signal: AbortSignal,
  ): Promise<{ id: string; total: Vnd; isPayable: boolean }> {
    const { id, total, status, expiresAt } = await this.views.find(buyerId, orderId, signal);
    const isInTime = expiresAt !== null && expiresAt.getTime() > Date.now();
    return { id, total, isPayable: status === 'pending_payment' && isInTime };
  }

  /**
   * Records that an order is paid. Can be repeated. It also accepts an order whose
   * time is up but that was not cancelled yet: its stock is still held.
   */
  async confirm(orderId: string, signal: AbortSignal): Promise<'confirmed' | 'cancelled'> {
    const state = await this.orders.moveTo(orderId, 'confirmed', signal);
    if (state === 'cancelled') return 'cancelled';
    if (!state || !isPaid(state)) throw new Error('only a placed order can be paid');
    return 'confirmed';
  }
}
