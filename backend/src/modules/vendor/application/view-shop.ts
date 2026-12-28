import type { PublicShop, PublicShopRepository } from '../domain/public-shop.js';
import { isSlug } from '../domain/shop.js';
import type { ShopOwners } from '../domain/shop-review.js';
import { shopNotFound } from './admin-shop.js';

export class ViewShop {
  constructor(
    private readonly shops: PublicShopRepository,
    private readonly owners: ShopOwners,
  ) {}

  /** Every shop that is not public looks like one that does not exist. */
  async execute(slug: string, signal: AbortSignal): Promise<PublicShop> {
    if (!isSlug(slug)) throw shopNotFound();
    const found = await this.shops.findApproved(slug, signal);
    if (!found) throw shopNotFound();
    // Asked every time, so closing an account hides its shop at once.
    const owner = await this.owners.find(found.ownerId, signal);
    if (!owner?.active) throw shopNotFound();
    return found.shop;
  }
}
