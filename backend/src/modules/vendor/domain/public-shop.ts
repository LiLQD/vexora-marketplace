import type { ShopDetails } from './shop.js';

export type PublicShop = ShopDetails & { id: string; approvedAt: Date };
export type ApprovedShop = { ownerId: string; shop: PublicShop };

/** Returns approved shops only. */
export interface PublicShopRepository {
  findApproved(slug: string, signal: AbortSignal): Promise<ApprovedShop | undefined>;
  findManyApproved(shopIds: readonly string[], signal: AbortSignal): Promise<ApprovedShop[]>;
}

/** Implemented by IAM, which owns the accounts. */
export interface ActiveOwners {
  among(ownerIds: readonly string[], signal: AbortSignal): Promise<ReadonlySet<string>>;
}
