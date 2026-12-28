import { AppError } from '../../../shared/errors/app-error.js';
import { type Page, readCursor, writeCursor } from '../../../shared/paging/page.js';
import { slugProblem } from '../../../shared/text/slug.js';
import { isUuid } from '../../../shared/text/uuid.js';
import type {
  PublicShop,
  PublicShops,
  PublishedProduct,
  PublishedProductRepository,
  PublishedProductSummary,
  WithShop,
} from '../domain/public-product.js';

const PAGE_SIZE = 20;
/** Bounds the work of one request when many products belong to closed shops. */
const MAX_READS = 5;

type Options = { cursor?: string | undefined; category?: string; shop?: string };

/** What anyone can see: published products of open shops. */
export class BrowseProducts {
  constructor(
    private readonly products: PublishedProductRepository,
    private readonly shops: PublicShops,
  ) {}

  /**
   * Products of closed shops are left out after reading, because only vendor knows
   * them. So a page can be short, or even empty, while more pages follow.
   */
  async list(
    options: Options,
    signal: AbortSignal,
  ): Promise<Page<WithShop<PublishedProductSummary>>> {
    let position = options.cursor === undefined ? undefined : readCursor(options.cursor);
    if (options.cursor !== undefined && !position) {
      const fields = { cursor: 'is not one that this list returned' };
      throw new AppError('validation', 'validation_failed', 'Invalid list options', { fields });
    }
    /** Every shop that was asked about, with undefined for closed ones. */
    const shops = new Map<string, PublicShop | undefined>();
    const filter: { shopId?: string; categoryId?: string } = {};
    if (options.category !== undefined) {
      filter.categoryId = await this.categoryId(options.category, signal);
    }
    if (options.shop !== undefined) {
      const shop = await this.shops.findBySlug(options.shop, signal);
      if (!shop) throw new AppError('not_found', 'shop_not_found', 'Shop not found');
      shops.set(shop.id, shop);
      filter.shopId = shop.id;
    }

    const items: WithShop<PublishedProductSummary>[] = [];
    for (let reads = 0; reads < MAX_READS && items.length < PAGE_SIZE; reads++) {
      const found = await this.products.list(filter, position, PAGE_SIZE + 1, signal);
      const unknown = found.map(({ shopId }) => shopId).filter((id) => !shops.has(id));
      const open = await this.openShops(unknown, signal);
      for (const id of unknown) shops.set(id, open.get(id));
      for (const product of found) {
        const shop = shops.get(product.shopId);
        if (shop && items.length === PAGE_SIZE) break;
        if (shop) items.push({ ...product, shop });
        position = { at: product.publishedAt, id: product.id };
        if (product === found.at(-1) && found.length <= PAGE_SIZE) {
          return { items, nextCursor: null };
        }
      }
      if (found.length === 0) return { items, nextCursor: null };
    }
    return { items, nextCursor: position ? writeCursor(position) : null };
  }

  /** Every product that is not public looks like one that does not exist. */
  async find(productId: string, signal: AbortSignal): Promise<WithShop<PublishedProduct>> {
    const product = isUuid(productId) ? await this.products.find(productId, signal) : undefined;
    const shop = product && (await this.openShops([product.shopId], signal)).get(product.shopId);
    if (!shop) throw new AppError('not_found', 'product_not_found', 'Product not found');
    return { ...product, shop };
  }

  private async openShops(ids: string[], signal: AbortSignal) {
    const distinct = [...new Set(ids)];
    return distinct.length > 0
      ? this.shops.findMany(distinct, signal)
      : new Map<string, PublicShop>();
  }

  private async categoryId(slug: string, signal: AbortSignal): Promise<string> {
    const isSlug = slugProblem(slug) === undefined;
    const id = isSlug ? await this.products.findCategoryId(slug, signal) : undefined;
    if (!id) throw new AppError('not_found', 'category_not_found', 'Category not found');
    return id;
  }
}
