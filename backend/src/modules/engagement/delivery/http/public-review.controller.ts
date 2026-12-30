import { Controller, Get, Param, Query } from '@nestjs/common';
import { BrowseReviews } from '../../application/browse-reviews.js';
import { present } from './review.presenter.js';

/** Needs no login. */
@Controller('api/v1/engagement/public/products/:productId/reviews')
export class PublicReviewController {
  constructor(private readonly reviews: BrowseReviews) {}

  @Get()
  async list(@Param('productId') productId: string, @Query('cursor') cursor: unknown) {
    // A repeated parameter arrives as a list, and is refused like any other unknown value.
    const position = cursor === undefined || typeof cursor === 'string' ? cursor : '';
    const signal = AbortSignal.timeout(2_000);
    const { summary, items, nextCursor } = await this.reviews.list(productId, position, signal);
    return {
      average_rating: summary.average,
      review_count: summary.count,
      reviews: items.map((item) => ({ ...present(item), author_name: item.authorName })),
      next_cursor: nextCursor,
    };
  }
}
