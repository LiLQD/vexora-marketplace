import type { ShopDetails } from './shop.js';

export type PublicShop = ShopDetails & { approvedAt: Date };

export interface PublicShopRepository {
  /** Returns approved shops only. */
  findApproved(
    slug: string,
    signal: AbortSignal,
  ): Promise<{ ownerId: string; shop: PublicShop } | undefined>;
}
