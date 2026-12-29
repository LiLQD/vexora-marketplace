import type { CartRepository, CartShop } from '../domain/cart.js';
import type { ManageCart } from './manage-cart.js';

/** For the order module: what a buyer collected from one shop. */
export class Baskets {
  constructor(
    private readonly cart: Pick<ManageCart, 'view'>,
    private readonly carts: Pick<CartRepository, 'removeOrdered'>,
  ) {}

  /** Returns undefined when the cart has nothing that this shop offers now. */
  async find(userId: string, shopSlug: string, signal: AbortSignal): Promise<CartShop | undefined> {
    const { shops } = await this.cart.view(userId, signal);
    return shops.find(({ shop }) => shop.slug === shopSlug);
  }

  /** Can be repeated at any time: it leaves items alone that changed after `orderedAt`. */
  async removeOrdered(
    userId: string,
    items: readonly { productId: string; quantity: number }[],
    orderedAt: Date,
    signal: AbortSignal,
  ): Promise<void> {
    await this.carts.removeOrdered(userId, items, orderedAt, signal);
  }
}
