import { AppError } from '../../../shared/errors/app-error.js';
import { slugProblem } from '../../../shared/text/slug.js';
import type { Baskets, Sellers, Shops, Stock } from '../domain/checkout.js';
import {
  cleanRecipient,
  type Order,
  type OrderDraft,
  type OrderRepository,
  orderTotal,
  type Recipient,
  recipientProblems,
  type SavedOrder,
} from '../domain/order.js';
import { isPlaced, type OrderStatus } from '../domain/order-status.js';

export type CheckoutInput = {
  key?: string | undefined;
  shop?: string | undefined;
  recipientName?: string | undefined;
  phone?: string | undefined;
  address?: string | undefined;
  expectedTotal?: number | undefined;
};
type Checkout = { key: string; shop: string; recipient: Recipient; expectedTotal: number };

/**
 * Orders everything in the cart from one shop. The order, the stock, and the cart
 * belong to different modules, so no transaction covers them. Instead every step
 * can be repeated: a request that failed anywhere continues when it is sent again
 * with the same key.
 */
export class PlaceOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly baskets: Baskets,
    private readonly stock: Stock,
    private readonly shops: Shops,
    private readonly sellers: Sellers,
  ) {}

  async place(buyerId: string, input: CheckoutInput, signal: AbortSignal): Promise<Order> {
    const checkout = checked(input);
    const order =
      (await this.earlier(buyerId, checkout.key, signal)) ??
      (await this.save(buyerId, checkout, signal));
    if (!isSameCheckout(order, checkout)) {
      const message = 'This Idempotency-Key was used for an order with other details';
      throw new AppError('conflict', 'idempotency_key_reused', message);
    }
    const status = isPlaced(order.status) ? order.status : await this.finish(order, signal);
    // Also for an order that was placed before: the request may have failed right here.
    await this.baskets.removeOrdered(buyerId, order.items, order.createdAt, signal);
    return { ...order, status };
  }

  /** The order that this key belongs to, finished or not. */
  private async earlier(buyerId: string, key: string, signal: AbortSignal) {
    const found = await this.orders.findByKey(buyerId, key, signal);
    if (found?.status !== 'abandoned') return found;
    await this.discard(found.id, signal);
    return undefined;
  }

  private async save(
    buyerId: string,
    { key, shop, recipient, expectedTotal }: Checkout,
    signal: AbortSignal,
  ): Promise<SavedOrder> {
    const basket = await this.baskets.find(buyerId, shop, signal);
    if (!basket) throw nothingToOrder();
    if ((await this.sellers.find(buyerId, signal))?.shopId === basket.shop.id) {
      throw new AppError('conflict', 'own_shop', 'You cannot order from your own shop');
    }
    if (basket.items.some(({ status }) => status !== 'available')) throw notEnoughStock();
    const items = basket.items.map(({ productId, name, price, quantity }) => ({
      productId,
      name,
      price,
      quantity,
    }));
    const { id, name, slug } = basket.shop;
    const total = orderTotal(items);
    if (total !== expectedTotal) {
      const message = 'The total is no longer what you confirmed; view the cart again';
      throw new AppError('conflict', 'total_changed', message);
    }
    const draft: OrderDraft = { shop: { id, name, slug }, items, total, recipient };
    const saved = await this.orders.create(buyerId, key, draft, signal);
    // The same request ran at the same time, and was refused.
    if (!saved) throw notEnoughStock();
    return saved;
  }

  /** Holds the stock. The same request may be doing this at the same time. */
  private async finish(order: SavedOrder, signal: AbortSignal): Promise<OrderStatus> {
    const isOpen = (await this.shops.findMany([order.shop.id], signal)).has(order.shop.id);
    const items = order.items.map(({ productId, quantity }) => ({ productId, quantity }));
    const outcome = isOpen ? await this.stock.reserve(order.id, items, signal) : undefined;
    if (outcome === 'order_changed') throw new Error('stock is held for other items');
    const next = outcome === 'reserved' ? 'pending_payment' : 'abandoned';
    // The state decides, not the outcome: only one of simultaneous requests can set it.
    const status = await this.orders.moveTo(order.id, next, signal);
    if (status && isPlaced(status)) return status;
    await this.discard(order.id, signal);
    throw isOpen ? notEnoughStock() : nothingToOrder();
  }

  /**
   * Stock first: the order must not disappear while something may be held for it.
   * Releasing also refuses a reservation that arrives later.
   */
  private async discard(orderId: string, signal: AbortSignal): Promise<void> {
    await this.stock.release(orderId, signal);
    await this.orders.deleteAbandoned(orderId, signal);
  }
}

const nothingToOrder = () =>
  new AppError('conflict', 'nothing_to_order', 'The cart has nothing that this shop offers now');
const notEnoughStock = () =>
  new AppError('conflict', 'not_enough_stock', 'The shop does not have enough of every item');

/** The total was compared with the prices when the order was saved. */
const isSameCheckout = (
  { shop, total, recipient }: SavedOrder,
  { shop: slug, expectedTotal, recipient: given }: Checkout,
): boolean =>
  shop.slug === slug &&
  total === expectedTotal &&
  recipient.name === given.name &&
  recipient.phone === given.phone &&
  recipient.address === given.address;

function checked(input: CheckoutInput): Checkout {
  const { key = '', shop = '', recipientName = '', phone = '', address = '' } = input;
  const { expectedTotal = 0 } = input;
  const recipient = cleanRecipient({ name: recipientName, phone, address });
  const problems = {
    idempotency_key: /^[A-Za-z0-9_-]{16,64}$/.test(key)
      ? undefined
      : 'the Idempotency-Key header must be 16 to 64 letters, digits, hyphens, or underscores',
    shop: slugProblem(shop),
    ...recipientProblems(recipient),
    expected_total: expectedTotal > 0 ? undefined : 'must be the total that the buyer confirmed',
  };
  const fields = Object.fromEntries(
    Object.entries(problems).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  if (Object.keys(fields).length > 0) {
    throw new AppError('validation', 'validation_failed', 'Invalid order fields', { fields });
  }
  return { key, shop, recipient, expectedTotal };
}
