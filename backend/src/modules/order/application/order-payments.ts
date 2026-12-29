import type { Vnd } from '../../../shared/money/vnd.js';
import type { Stock } from '../domain/checkout.js';
import type { EarnedOrder, OrderRepository } from '../domain/order.js';
import { isPaid, type RefundReason } from '../domain/order-status.js';
import type { FulfilOrders } from './fulfil-orders.js';
import { returnStock } from './return-stock.js';
import type { ViewOrders } from './view-orders.js';

/** For the payment module: what an order costs, and what became of its money. */
export class OrderPayments {
  constructor(
    private readonly orders: Pick<
      OrderRepository,
      'moveTo' | 'refund' | 'markStockReleased' | 'findUncredited' | 'markCredited'
    >,
    private readonly views: Pick<ViewOrders, 'find'>,
    private readonly sales: Pick<FulfilOrders, 'find'>,
    private readonly stock: Pick<Stock, 'release'>,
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

  /** Fails like viewing an order does, when the seller's shop has no such paid order. */
  async findSold(sellerId: string, orderId: string, signal: AbortSignal): Promise<{ id: string }> {
    const { id } = await this.sales.find(sellerId, orderId, signal);
    return { id };
  }

  /**
   * Records that an order is paid. Can be repeated. It also accepts an order whose
   * time is up but that was not cancelled yet: its stock is still held. A closed
   * order needs no money any more.
   */
  async confirm(orderId: string, signal: AbortSignal): Promise<'confirmed' | 'closed'> {
    const state = await this.orders.moveTo(orderId, 'confirmed', signal);
    if (state === 'cancelled' || state === 'refunded') return 'closed';
    if (!state || !isPaid(state)) throw new Error('only a placed order can be paid');
    return 'confirmed';
  }

  /** Completed orders whose seller may not have the money yet, the oldest first. */
  async findEarned(limit: number, signal: AbortSignal): Promise<EarnedOrder[]> {
    return this.orders.findUncredited(limit, signal);
  }

  /** Can be repeated. Afterwards findEarned() leaves the order out. */
  async markCredited(orderId: string, signal: AbortSignal): Promise<void> {
    await this.orders.markCredited(orderId, signal);
  }

  /**
   * Ends a paid order and gives its stock back. Can be repeated. The state is checked
   * under a lock, so an order is never both shipped and refunded.
   */
  async refund(
    orderId: string,
    reason: RefundReason,
    signal: AbortSignal,
  ): Promise<'refunded' | 'refused'> {
    if ((await this.orders.refund(orderId, reason, signal)) !== 'refunded') return 'refused';
    await returnStock(this.orders, this.stock, orderId, signal);
    return 'refunded';
  }
}
