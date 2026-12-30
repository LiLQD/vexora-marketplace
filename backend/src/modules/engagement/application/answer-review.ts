import { AppError } from '../../../shared/errors/app-error.js';
import { tidyText } from '../../../shared/text/plain-text.js';
import { isUuid } from '../../../shared/text/uuid.js';
import {
  type ProductShops,
  type ReplyRepository,
  replyProblem,
  type Sellers,
} from '../domain/reply.js';
import type { Reply } from '../domain/review.js';
import { reviewNotFound } from './review-not-found.js';

/** What sellers answer below the reviews of their products. */
export class AnswerReview {
  constructor(
    private readonly replies: ReplyRepository,
    private readonly sellers: Sellers,
    private readonly products: ProductShops,
  ) {}

  /** Sets the one reply, so a request can be repeated. */
  async save(
    userId: string,
    reviewId: string,
    rawText: string,
    signal: AbortSignal,
  ): Promise<Reply> {
    const text = tidyText(rawText);
    const problem = replyProblem(text);
    if (problem) {
      const fields = { text: problem };
      throw new AppError('validation', 'validation_failed', 'Invalid reply fields', { fields });
    }
    await this.checkSeller(userId, reviewId, signal);
    // The review may have been hidden or removed since the check.
    const reply = await this.replies.saveReply(reviewId, text, signal);
    if (!reply) throw reviewNotFound();
    return reply;
  }

  /** Succeeds as well when there is no reply. */
  async remove(userId: string, reviewId: string, signal: AbortSignal): Promise<void> {
    await this.checkSeller(userId, reviewId, signal);
    await this.replies.removeReply(reviewId, signal);
  }

  /** A review of another shop's product looks like one that does not exist. */
  private async checkSeller(userId: string, reviewId: string, signal: AbortSignal): Promise<void> {
    const seller = await this.sellers.find(userId, signal);
    if (!seller?.approved) {
      const message = 'You need an approved shop to answer reviews';
      throw new AppError('conflict', 'shop_not_approved', message);
    }
    const productId = isUuid(reviewId)
      ? await this.replies.findProductId(reviewId, signal)
      : undefined;
    const shopId = productId && (await this.products.find(productId, signal));
    if (shopId !== seller.shopId) throw reviewNotFound();
  }
}
