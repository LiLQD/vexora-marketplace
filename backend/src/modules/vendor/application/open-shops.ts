import type { ActiveOwners, PublicShop, PublicShopRepository } from '../domain/public-shop.js';
import { isSlug } from '../domain/shop.js';

/**
 * The one place that decides which shops the public can see: approved ones whose
 * owner has an active account. It asks every time, so closing either hides the
 * shop at once.
 */
export class OpenShops {
  constructor(
    private readonly shops: PublicShopRepository,
    private readonly owners: ActiveOwners,
  ) {}

  async findBySlug(slug: string, signal: AbortSignal): Promise<PublicShop | undefined> {
    const found = isSlug(slug) ? await this.shops.findApproved(slug, signal) : undefined;
    if (!found) return undefined;
    const active = await this.owners.among([found.ownerId], signal);
    return active.has(found.ownerId) ? found.shop : undefined;
  }

  /** Returns the open ones of these shops, by their IDs. */
  async findMany(
    shopIds: readonly string[],
    signal: AbortSignal,
  ): Promise<Map<string, PublicShop>> {
    if (shopIds.length === 0) return new Map();
    const found = await this.shops.findManyApproved(shopIds, signal);
    const ownerIds = found.map(({ ownerId }) => ownerId);
    const active = await this.owners.among(ownerIds, signal);
    return new Map(
      found.filter(({ ownerId }) => active.has(ownerId)).map(({ shop }) => [shop.id, shop]),
    );
  }
}
