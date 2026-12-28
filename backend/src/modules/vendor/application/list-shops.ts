import { AppError } from '../../../shared/errors/app-error.js';
import { isUuid } from '../../../shared/text/uuid.js';
import { SHOP_STATUSES } from '../domain/shop.js';
import type { QueuePosition, ReviewedShop, ShopReviewRepository } from '../domain/shop-review.js';

const PAGE_SIZE = 20;

export class ListShops {
  constructor(private readonly shops: ShopReviewRepository) {}

  /** Without a cursor it starts with the shop that has waited longest. */
  async execute(
    input: { status: string; cursor: string | undefined },
    signal: AbortSignal,
  ): Promise<{ shops: ReviewedShop[]; nextCursor: string | null }> {
    const status = SHOP_STATUSES.find((known) => known === input.status);
    const after = input.cursor === undefined ? undefined : decode(input.cursor);
    const isInvalid = input.cursor !== undefined && !after;
    if (!status || isInvalid) {
      const fields = {
        ...(!status && { status: `must be one of: ${SHOP_STATUSES.join(', ')}` }),
        ...(isInvalid && { cursor: 'is not one that this list returned' }),
      };
      throw new AppError('validation', 'validation_failed', 'Invalid list options', { fields });
    }
    // One more than fits shows whether there is another page.
    const found = await this.shops.list(status, after, PAGE_SIZE + 1, signal);
    const shops = found.slice(0, PAGE_SIZE);
    const last = shops.at(-1);
    return { shops, nextCursor: found.length > PAGE_SIZE && last ? encode(last) : null };
  }
}

// The cursor holds the position itself, not only the ID: the shop may move in the queue meanwhile.
const encode = ({ submittedAt, id }: QueuePosition): string =>
  Buffer.from(`${submittedAt.toISOString()} ${id}`).toString('base64url');

function decode(cursor: string): QueuePosition | undefined {
  const [time = '', id = ''] = Buffer.from(cursor, 'base64url').toString().split(' ');
  const submittedAt = new Date(time);
  if (!/^20\d\d-/.test(time) || Number.isNaN(submittedAt.getTime()) || !isUuid(id))
    return undefined;
  // Accepts only what encode() returns.
  return encode({ submittedAt, id }) === cursor ? { submittedAt, id } : undefined;
}
