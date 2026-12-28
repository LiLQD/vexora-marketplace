import type { Vnd } from '../../../shared/money/vnd.js';
import type { Position } from '../../../shared/paging/page.js';
import type { Category } from './category.js';

/** A product as strangers see it. The exact stock stays with the seller. */
export type PublishedProductSummary = {
  id: string;
  shopId: string;
  name: string;
  price: Vnd;
  /** Null for some products published before categories existed. */
  category: Category | null;
  inStock: boolean;
  /** When it was first published. */
  publishedAt: Date;
};
export type PublishedProduct = PublishedProductSummary & { description: string };

export type PublicShop = { id: string; name: string; slug: string };
export type WithShop<T> = T & { shop: PublicShop };

/**
 * Returns published products only. It cannot know whether their shops are open, so
 * callers must ask PublicShops before they show anything.
 */
export interface PublishedProductRepository {
  /** The last published first, starting behind a position. */
  list(
    filter: { shopId?: string; categoryId?: string },
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ): Promise<PublishedProductSummary[]>;
  find(productId: string, signal: AbortSignal): Promise<PublishedProduct | undefined>;
  findCategoryId(slug: string, signal: AbortSignal): Promise<string | undefined>;
}

/** Implemented by vendor, which owns the shops. Returns shops that are open to the public. */
export interface PublicShops {
  findBySlug(slug: string, signal: AbortSignal): Promise<PublicShop | undefined>;
  findMany(
    shopIds: readonly string[],
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, PublicShop>>;
}
