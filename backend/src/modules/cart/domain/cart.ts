import { type Vnd, vnd } from '../../../shared/money/vnd.js';

export const MAX_QUANTITY = 99;
export const MAX_PRODUCTS = 100;

export type CartItem = {
  productId: string;
  /** As the buyer last saw it, for when the product is gone. */
  name: string;
  quantity: number;
};

/** What a buyer can get now. */
export type Offer = {
  name: string;
  price: Vnd;
  available: number;
  shop: { id: string; name: string; slug: string };
};

export type OfferedItem = CartItem & {
  price: Vnd;
  lineTotal: Vnd;
  status: 'available' | 'not_enough_stock';
};
export type CartShop = {
  shop: Offer['shop'];
  items: OfferedItem[];
  /** Of the available items. */
  subtotal: Vnd;
};
export type Cart = {
  shops: CartShop[];
  /** Products that the public can no longer see. */
  unavailable: CartItem[];
  /** Of the available items in all shops. */
  total: Vnd;
};

export function quantityProblem(quantity: number | undefined): string | undefined {
  if (quantity === undefined) return 'is required';
  if (Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= MAX_QUANTITY) return undefined;
  return `must be a whole number from 1 to ${MAX_QUANTITY}`;
}

/** Applies current names, prices, and stock. Keeps the order of the items within and between shops. */
export function priceCart(items: readonly CartItem[], offers: ReadonlyMap<string, Offer>): Cart {
  const shops = new Map<string, CartShop>();
  const unavailable: CartItem[] = [];
  for (const item of items) {
    const offer = offers.get(item.productId);
    if (!offer) {
      unavailable.push(item);
      continue;
    }
    const { name, price, available, shop } = offer;
    const status = available >= item.quantity ? 'available' : 'not_enough_stock';
    const lineTotal = vnd(price * item.quantity);
    const group = shops.get(shop.id) ?? { shop, items: [], subtotal: vnd(0) };
    shops.set(shop.id, group);
    group.items.push({ ...item, name, price, lineTotal, status });
    if (status === 'available') group.subtotal = vnd(group.subtotal + lineTotal);
  }
  const groups = [...shops.values()];
  const total = groups.reduce((sum, { subtotal }) => vnd(sum + subtotal), vnd(0));
  return { shops: groups, unavailable, total };
}

/** Each user has one cart. An aborted signal must leave no later effect. */
export interface CartRepository {
  /** The first added first. */
  list(userId: string, signal: AbortSignal): Promise<CartItem[]>;
  /** Adds the product or replaces its quantity and name. Its place in the cart stays. */
  set(userId: string, item: CartItem, signal: AbortSignal): Promise<'saved' | 'cart_full'>;
  /** Does nothing if the product is not in the cart. */
  remove(userId: string, productId: string, signal: AbortSignal): Promise<void>;
  clear(userId: string, signal: AbortSignal): Promise<void>;
  /** Removes the items that still have this quantity and did not change after `orderedAt`. */
  removeOrdered(
    userId: string,
    items: readonly Pick<CartItem, 'productId' | 'quantity'>[],
    orderedAt: Date,
    signal: AbortSignal,
  ): Promise<void>;
}

/** Implemented by catalog. Leaves out products that the public cannot see. */
export interface Offers {
  findMany(productIds: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, Offer>>;
}
