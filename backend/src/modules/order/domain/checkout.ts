import type { Vnd } from '../../../shared/money/vnd.js';
import type { OrderShop } from './order.js';

/** What a buyer collected from one shop, with current names, prices, and stock. */
export type Basket = {
  shop: OrderShop;
  items: {
    productId: string;
    name: string;
    price: Vnd;
    quantity: number;
    status: 'available' | 'not_enough_stock';
  }[];
};

/** Implemented by cart. */
export interface Baskets {
  /** Returns undefined when the cart has nothing that this shop offers now. */
  find(buyerId: string, shopSlug: string, signal: AbortSignal): Promise<Basket | undefined>;
  /** Leaves items alone that the buyer changed or added again since then. Can be repeated. */
  removeOrdered(
    buyerId: string,
    items: readonly { productId: string; quantity: number }[],
    orderedAt: Date,
    signal: AbortSignal,
  ): Promise<void>;
}

/** Implemented by catalog. Everything can be repeated. */
export interface Stock {
  reserve(
    orderId: string,
    items: readonly { productId: string; quantity: number }[],
    signal: AbortSignal,
  ): Promise<'reserved' | 'order_closed' | 'order_changed' | { short: unknown[] }>;
  /** Afterwards the order can never reserve again. */
  release(orderId: string, signal: AbortSignal): Promise<'released' | 'already_shipped'>;
  /** The reserved items leave the shop for good. */
  ship(orderId: string, signal: AbortSignal): Promise<'shipped' | 'not_reserved'>;
}

/** Implemented by vendor. */
export interface Shops {
  /** Returns the shops that are open to the public. */
  findMany(shopIds: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, unknown>>;
}
export interface Sellers {
  find(userId: string, signal: AbortSignal): Promise<{ shopId: string } | undefined>;
}
