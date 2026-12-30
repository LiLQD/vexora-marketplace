import { AppError } from '../../../shared/errors/app-error.js';
import { tidyText } from '../../../shared/text/plain-text.js';
import { isUuid } from '../../../shared/text/uuid.js';
import {
  type Purchases,
  type Review,
  type ReviewRepository,
  reviewProblems,
} from '../domain/review.js';

type Input = { rating: number | undefined; text: string | undefined };

/** What a buyer thinks of a product they received. */
export class ManageOwnReview {
  constructor(
    private readonly reviews: Pick<ReviewRepository, 'save' | 'find' | 'remove'>,
    private readonly purchases: Purchases,
  ) {}

  /**
   * Sets the whole review, so a request can be repeated. The purchase is checked in
   * another module first. That is safe, because a completed order stays completed.
   */
  async save(
    buyerId: string,
    productId: string,
    input: Input,
    signal: AbortSignal,
  ): Promise<Review> {
    const { rating } = input;
    const text = tidyText(input.text ?? '');
    const problems = Object.entries(reviewProblems({ rating, text })).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    );
    if (rating === undefined || problems.length > 0) {
      const fields = Object.fromEntries(problems);
      throw new AppError('validation', 'validation_failed', 'Invalid review fields', { fields });
    }
    const isBought =
      isUuid(productId) && (await this.purchases.include(buyerId, productId, signal));
    if (!isBought) {
      const message = 'You can only review products from your completed orders';
      throw new AppError('conflict', 'product_not_received', message);
    }
    return this.reviews.save(buyerId, productId, { rating, text }, signal);
  }

  async find(buyerId: string, productId: string, signal: AbortSignal): Promise<Review> {
    const review = isUuid(productId)
      ? await this.reviews.find(buyerId, productId, signal)
      : undefined;
    if (!review) throw new AppError('not_found', 'review_not_found', 'Review not found');
    return review;
  }

  /** Succeeds as well when there is no review. */
  async remove(buyerId: string, productId: string, signal: AbortSignal): Promise<void> {
    if (isUuid(productId)) await this.reviews.remove(buyerId, productId, signal);
  }
}
