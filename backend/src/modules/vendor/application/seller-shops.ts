import type { ShopRepository } from '../domain/shop.js';

/** For other modules: which shop a user sells for, and whether it is approved now. */
export class SellerShops {
  constructor(private readonly shops: ShopRepository) {}

  async find(
    ownerId: string,
    signal: AbortSignal,
  ): Promise<{ shopId: string; approved: boolean } | undefined> {
    const shop = await this.shops.findByOwner(ownerId, signal);
    return shop && { shopId: shop.id, approved: shop.status === 'approved' };
  }
}
