import { AppError } from '../../../shared/errors/app-error.js';
import { type Page, readCursor, toPage } from '../../../shared/paging/page.js';
import { isUuid } from '../../../shared/text/uuid.js';
import type { Sellers, Stock } from '../domain/checkout.js';
import type { Order, OrderRepository, OrderSummary } from '../domain/order.js';
import { FULFILMENT_STEPS, SHOP_STATUSES } from '../domain/order-status.js';
import { shipStock } from './ship-stock.js';

const PAGE_SIZE = 20;

/**
 * What sellers do with the paid orders of their own shop. It works for a suspended
 * shop too: its buyers have paid, and still expect their items.
 */
export class FulfilOrders {
  constructor(
    private readonly orders: Pick<
      OrderRepository,
      'listForShop' | 'findForShop' | 'moveTo' | 'markStockShipped'
    >,
    private readonly stock: Pick<Stock, 'ship'>,
    private readonly sellers: Sellers,
  ) {}

  /** Someone without a shop has no orders. */
  async list(
    userId: string,
    input: { status: string; cursor: string | undefined },
    signal: AbortSignal,
  ): Promise<Page<OrderSummary>> {
    const status = SHOP_STATUSES.find((known) => known === input.status);
    const after = input.cursor === undefined ? undefined : readCursor(input.cursor);
    const isInvalid = input.cursor !== undefined && !after;
    if (!status || isInvalid) {
      const fields = {
        ...(!status && { status: `must be one of: ${SHOP_STATUSES.join(', ')}` }),
        ...(isInvalid && { cursor: 'is not one that this list returned' }),
      };
      throw new AppError('validation', 'validation_failed', 'Invalid list options', { fields });
    }
    const seller = await this.sellers.find(userId, signal);
    if (!seller) return { items: [], nextCursor: null };
    const { shopId } = seller;
    const found = await this.orders.listForShop(shopId, status, after, PAGE_SIZE + 1, signal);
    return toPage(found, PAGE_SIZE, ({ createdAt, id }) => ({ at: createdAt, id }));
  }

  /** An unpaid order, or one of another shop, looks like one that does not exist. */
  async find(userId: string, orderId: string, signal: AbortSignal): Promise<Order> {
    const seller = isUuid(orderId) ? await this.sellers.find(userId, signal) : undefined;
    const order = seller && (await this.orders.findForShop(seller.shopId, orderId, signal));
    if (!order) throw new AppError('not_found', 'order_not_found', 'Order not found');
    return order;
  }

  /** Can be repeated. If the stock cannot be changed now, the cleanup does it. */
  async setStatus(
    userId: string,
    orderId: string,
    rawStatus: string,
    signal: AbortSignal,
  ): Promise<Order> {
    const status = FULFILMENT_STEPS.find((known) => known === rawStatus);
    if (!status) {
      const fields = { status: `must be one of: ${FULFILMENT_STEPS.join(', ')}` };
      throw new AppError('validation', 'validation_failed', 'Invalid status fields', { fields });
    }
    const { id } = await this.find(userId, orderId, signal);
    // The state is checked again under a lock, so the order cannot be refunded at the same time.
    if ((await this.orders.moveTo(id, status, signal)) !== status) {
      const message = 'The order cannot change to this status now';
      throw new AppError('conflict', 'order_status_conflict', message);
    }
    if (status === 'shipping') await shipStock(this.orders, this.stock, id, signal);
    return this.find(userId, id, signal);
  }
}
