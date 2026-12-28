import type { Vnd } from '../../../shared/money/vnd.js';
import type { PublicShop } from './public-product.js';

/** What a buyer can get now. */
export type ProductOffer = {
  id: string;
  name: string;
  price: Vnd;
  /** How many are not reserved for orders. */
  available: number;
  shop: PublicShop;
};

/** Returns published products only, whether their shops are open or not. */
export interface ProductOfferRepository {
  findMany(
    productIds: readonly string[],
    signal: AbortSignal,
  ): Promise<(Omit<ProductOffer, 'shop'> & { shopId: string })[]>;
}
