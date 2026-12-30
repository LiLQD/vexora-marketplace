import { AppError } from '../../../shared/errors/app-error.js';
import { type Page, toPage } from '../../../shared/paging/page.js';
import { isUuid } from '../../../shared/text/uuid.js';
import type {
  Authors,
  PublicProducts,
  PublicReview,
  RatingSummary,
  ReviewRepository,
} from '../domain/review.js';
import { readPosition } from './read-position.js';

const PAGE_SIZE = 20;

/** The reviews that anyone can read. */
export class BrowseReviews {
  constructor(
    private readonly reviews: Pick<ReviewRepository, 'summarize' | 'list'>,
    private readonly products: PublicProducts,
    private readonly authors: Authors,
  ) {}

  /** The reviews of a hidden product are hidden with it. */
  async list(
    rawProductId: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<Page<PublicReview> & { summary: RatingSummary }> {
    const after = readPosition(cursor);
    const productId = rawProductId.toLowerCase();
    const isPublic =
      isUuid(productId) && (await this.products.findMany([productId], signal)).has(productId);
    if (!isPublic) throw new AppError('not_found', 'product_not_found', 'Product not found');

    const summary = await this.reviews.summarize(productId, signal);
    const found = await this.reviews.list(productId, after, PAGE_SIZE + 1, signal);
    const { items, nextCursor } = toPage(found, PAGE_SIZE, ({ createdAt, id }) => ({
      at: createdAt,
      id,
    }));
    const buyerIds = items.map(({ buyerId }) => buyerId);
    const names = await this.authors.findMany(buyerIds, signal);
    const named = items.map(({ buyerId, ...review }) => ({
      ...review,
      authorName: names.get(buyerId) ?? null,
    }));
    return { summary, items: named, nextCursor };
  }
}
