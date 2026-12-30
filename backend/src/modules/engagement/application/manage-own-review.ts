import { AppError } from '../../../shared/errors/app-error.js';
import { tidyText } from '../../../shared/text/plain-text.js';
import { isUuid } from '../../../shared/text/uuid.js';
import {
  type OwnReview,
  type Purchases,
  type ReviewRepository,
  reviewProblems,
} from '../domain/review.js';
import { reviewNotFound } from './review-not-found.js';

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
  ): Promise<OwnReview> {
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
    const saved = await this.reviews.save(buyerId, productId, { rating, text }, signal);
    if (saved === 'review_hidden') throw reviewHidden();
    return saved;
  }

  async find(buyerId: string, productId: string, signal: AbortSignal): Promise<OwnReview> {
    const review = isUuid(productId)
      ? await this.reviews.find(buyerId, productId, signal)
      : undefined;
    if (!review) throw reviewNotFound();
    return review;
  }

  /** Succeeds as well when there is no review. */
  async remove(buyerId: string, productId: string, signal: AbortSignal): Promise<void> {
    if (!isUuid(productId)) return;
    const outcome = await this.reviews.remove(buyerId, productId, signal);
    if (outcome === 'review_hidden') throw reviewHidden();
  }
}

const reviewHidden = () => {
  const message = 'An admin hid this review, so it cannot be changed or removed';
  return new AppError('conflict', 'review_hidden', message);
};
