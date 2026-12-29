import { AppError } from '../../../shared/errors/app-error.js';
import { type Page, readCursor, toPage } from '../../../shared/paging/page.js';
import { isUuid } from '../../../shared/text/uuid.js';
import type { Order, OrderRepository, OrderSummary } from '../domain/order.js';

const PAGE_SIZE = 20;

/** What buyers see of their own orders. */
export class ViewOrders {
  constructor(private readonly orders: Pick<OrderRepository, 'list' | 'find'>) {}

  async list(
    buyerId: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<Page<OrderSummary>> {
    const after = cursor === undefined ? undefined : readCursor(cursor);
    if (cursor !== undefined && !after) {
      const fields = { cursor: 'is not one that this list returned' };
      throw new AppError('validation', 'validation_failed', 'Invalid list options', { fields });
    }
    const found = await this.orders.list(buyerId, after, PAGE_SIZE + 1, signal);
    return toPage(found, PAGE_SIZE, ({ createdAt, id }) => ({ at: createdAt, id }));
  }

  /** An order of someone else looks like one that does not exist. */
  async find(buyerId: string, orderId: string, signal: AbortSignal): Promise<Order> {
    const order = isUuid(orderId) ? await this.orders.find(buyerId, orderId, signal) : undefined;
    if (!order) throw new AppError('not_found', 'order_not_found', 'Order not found');
    return order;
  }
}
