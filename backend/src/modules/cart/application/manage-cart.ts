import { AppError } from '../../../shared/errors/app-error.js';
import { isUuid } from '../../../shared/text/uuid.js';
import {
  type Cart,
  type CartRepository,
  MAX_PRODUCTS,
  type Offers,
  priceCart,
  quantityProblem,
} from '../domain/cart.js';

/** The cart of one user. It reserves nothing: only an order holds stock. */
export class ManageCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly offers: Offers,
  ) {}

  async view(userId: string, signal: AbortSignal): Promise<Cart> {
    const items = await this.carts.list(userId, signal);
    const productIds = items.map(({ productId }) => productId);
    return priceCart(items, await this.offers.findMany(productIds, signal));
  }

  /** Sets the final quantity, so repeating a request changes nothing more. */
  async setItem(
    userId: string,
    rawProductId: string,
    quantity: number | undefined,
    signal: AbortSignal,
  ): Promise<Cart> {
    const problem = quantityProblem(quantity);
    if (quantity === undefined || problem !== undefined) {
      const fields = { quantity: problem ?? 'is required' };
      throw new AppError('validation', 'validation_failed', 'Invalid cart fields', { fields });
    }
    const productId = rawProductId.toLowerCase();
    const offers = isUuid(productId) ? await this.offers.findMany([productId], signal) : undefined;
    const offer = offers?.get(productId);
    if (!offer) throw new AppError('not_found', 'product_not_found', 'Product not found');
    if (offer.available < quantity) {
      const message = 'The shop does not have that many';
      throw new AppError('conflict', 'not_enough_stock', message);
    }
    const item = { productId, name: offer.name, quantity };
    if ((await this.carts.set(userId, item, signal)) === 'cart_full') {
      const message = `A cart holds at most ${MAX_PRODUCTS} different products`;
      throw new AppError('conflict', 'cart_full', message);
    }
    return this.view(userId, signal);
  }

  /** Succeeds as well when the product is not in the cart. */
  async removeItem(userId: string, productId: string, signal: AbortSignal): Promise<void> {
    if (isUuid(productId)) await this.carts.remove(userId, productId, signal);
  }

  async clear(userId: string, signal: AbortSignal): Promise<void> {
    await this.carts.clear(userId, signal);
  }
}
