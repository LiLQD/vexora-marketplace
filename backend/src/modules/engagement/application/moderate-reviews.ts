import { AppError } from '../../../shared/errors/app-error.js';
import { type Page, toPage } from '../../../shared/paging/page.js';
import { plainTextProblem, tidyText } from '../../../shared/text/plain-text.js';
import { isUuid } from '../../../shared/text/uuid.js';
import {
  type HiddenReview,
  type ModeratedReview,
  type ModerationRepository,
  REVIEW_STATUSES,
  type StatusChange,
} from '../domain/moderation.js';
import type { ProductShops, Sellers } from '../domain/reply.js';
import { readPosition } from './read-position.js';
import { reviewNotFound } from './review-not-found.js';

const PAGE_SIZE = 20;
const HISTORY_SIZE = 50;

type Input = {
  actorId: string;
  reviewId: string;
  status: string;
  /** The buyer sees why a review was hidden. */
  reason: string;
  requestId: string;
};

/** What admins do with reviews that break the rules. */
export class ModerateReviews {
  constructor(
    private readonly reviews: ModerationRepository,
    private readonly sellers: Sellers,
    private readonly products: ProductShops,
  ) {}

  async listHidden(cursor: string | undefined, signal: AbortSignal): Promise<Page<HiddenReview>> {
    const found = await this.reviews.listHidden(readPosition(cursor), PAGE_SIZE + 1, signal);
    return toPage(found, PAGE_SIZE, ({ hiddenAt, id }) => ({ at: hiddenAt, id }));
  }

  async view(
    reviewId: string,
    signal: AbortSignal,
  ): Promise<{ review: ModeratedReview; history: StatusChange[] }> {
    const review = await this.find(reviewId, signal);
    return { review, history: await this.reviews.history(review.id, HISTORY_SIZE, signal) };
  }

  /**
   * Hides a review, or restores it. Neither names a version: hiding must work while the
   * buyer keeps editing, and a hidden review cannot change before it is restored.
   */
  async changeStatus(input: Input, signal: AbortSignal): Promise<ModeratedReview> {
    const { actorId, requestId } = input;
    const { status, reason } = checked(input);
    const { id: reviewId, buyerId, productId } = await this.find(input.reviewId, signal);
    await this.refuseOwn(actorId, buyerId, productId, signal);
    const change = { reviewId, actorId, status, reason, requestId };
    const review = await this.reviews.changeStatus(change, signal);
    if (review === 'review_not_found') throw reviewNotFound();
    if (review === 'review_already_hidden') {
      throw new AppError('conflict', 'review_already_hidden', 'This review is already hidden');
    }
    if (review === 'review_not_hidden') {
      throw new AppError('conflict', 'review_not_hidden', 'This review is not hidden');
    }
    return review;
  }

  /** Nobody decides about what they wrote, or about what buyers say of their shop. */
  private async refuseOwn(
    adminId: string,
    buyerId: string,
    productId: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (buyerId === adminId) {
      throw new AppError('conflict', 'own_review', 'Another admin has to decide about your review');
    }
    const seller = await this.sellers.find(adminId, signal);
    if (seller && (await this.products.find(productId, signal)) === seller.shopId) {
      const message = 'Another admin has to decide about reviews of your shop';
      throw new AppError('conflict', 'own_shop', message);
    }
  }

  private async find(reviewId: string, signal: AbortSignal): Promise<ModeratedReview> {
    const review = isUuid(reviewId) ? await this.reviews.find(reviewId, signal) : undefined;
    if (!review) throw reviewNotFound();
    return review;
  }
}

function checked(input: Input) {
  const status = REVIEW_STATUSES.find((known) => known === input.status);
  const reason = tidyText(input.reason);
  const reasonProblem =
    reason === '' ? 'is required' : plainTextProblem(reason, 500, { lineBreaks: true });
  if (!status || reasonProblem) {
    const fields = {
      ...(!status && { status: `must be one of: ${REVIEW_STATUSES.join(', ')}` }),
      ...(reasonProblem && { reason: reasonProblem }),
    };
    throw new AppError('validation', 'validation_failed', 'Invalid status fields', { fields });
  }
  return { status, reason };
}
