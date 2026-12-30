import type { ProductShopRepository } from '../domain/product.js';

/** For other modules: which shop a product belongs to, whether it is published or not. */
export class ProductShops {
  constructor(private readonly products: ProductShopRepository) {}

  async find(productId: string, signal: AbortSignal): Promise<string | undefined> {
    return this.products.findShopId(productId, signal);
  }
}
