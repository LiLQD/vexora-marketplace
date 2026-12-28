import type { ProductOffer, ProductOfferRepository } from '../domain/product-offer.js';
import type { PublicShops } from '../domain/public-product.js';

/** For other modules: the current price and stock of products that the public can see. */
export class ProductOffers {
  constructor(
    private readonly products: ProductOfferRepository,
    private readonly shops: Pick<PublicShops, 'findMany'>,
  ) {}

  /** Returns the offers by product ID. Products that are not public are left out. */
  async findMany(
    productIds: readonly string[],
    signal: AbortSignal,
  ): Promise<Map<string, ProductOffer>> {
    if (productIds.length === 0) return new Map();
    const found = await this.products.findMany(productIds, signal);
    const shopIds = [...new Set(found.map(({ shopId }) => shopId))];
    const shops = await this.shops.findMany(shopIds, signal);
    return new Map(
      found.flatMap(({ shopId, ...product }) => {
        const shop = shops.get(shopId);
        return shop ? [[product.id, { ...product, shop }] as const] : [];
      }),
    );
  }
}
