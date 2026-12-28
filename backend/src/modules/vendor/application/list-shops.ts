import { AppError } from '../../../shared/errors/app-error.js';
import { type Page, readCursor, toPage } from '../../../shared/paging/page.js';
import { SHOP_STATUSES } from '../domain/shop.js';
import type { ReviewedShop, ShopReviewRepository } from '../domain/shop-review.js';

const PAGE_SIZE = 20;

export class ListShops {
  constructor(private readonly shops: ShopReviewRepository) {}

  /** Without a cursor it starts with the shop that has waited longest. */
  async execute(
    input: { status: string; cursor: string | undefined },
    signal: AbortSignal,
  ): Promise<Page<ReviewedShop>> {
    const status = SHOP_STATUSES.find((known) => known === input.status);
    const after = input.cursor === undefined ? undefined : readCursor(input.cursor);
    const isInvalid = input.cursor !== undefined && !after;
    if (!status || isInvalid) {
      const fields = {
        ...(!status && { status: `must be one of: ${SHOP_STATUSES.join(', ')}` }),
        ...(isInvalid && { cursor: 'is not one that this list returned' }),
      };
      throw new AppError('validation', 'validation_failed', 'Invalid list options', { fields });
    }
    const position = after && { submittedAt: after.at, id: after.id };
    const found = await this.shops.list(status, position, PAGE_SIZE + 1, signal);
    return toPage(found, PAGE_SIZE, ({ submittedAt, id }) => ({ at: submittedAt, id }));
  }
}
