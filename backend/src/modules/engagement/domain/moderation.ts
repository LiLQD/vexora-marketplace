import type { Position } from '../../../shared/paging/page.js';
import type { Review } from './review.js';

export const REVIEW_STATUSES = ['hidden', 'visible'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** What admins see. The date and reason are null while the review is visible. */
export type ModeratedReview = Review & {
  buyerId: string;
  productId: string;
  hiddenAt: Date | null;
  hiddenReason: string | null;
};
export type HiddenReview = ModeratedReview & { hiddenAt: Date };

/** What an admin decided, and the texts it was about. */
export type StatusChange = {
  status: ReviewStatus;
  reason: string;
  actorId: string;
  rating: number;
  text: string;
  reply: string | null;
  changedAt: Date;
};

export type NewStatus = {
  reviewId: string;
  actorId: string;
  status: ReviewStatus;
  reason: string;
  requestId: string;
};

export interface ModerationRepository {
  find(reviewId: string, signal: AbortSignal): Promise<ModeratedReview | undefined>;
  /** The latest first. */
  history(reviewId: string, limit: number, signal: AbortSignal): Promise<StatusChange[]>;
  /** The most recently hidden first, starting behind a position. */
  listHidden(
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ): Promise<HiddenReview[]>;
  /**
   * Changes the status and keeps that in the history in the same transaction.
   * An aborted signal must leave no later effect.
   */
  changeStatus(
    change: NewStatus,
    signal: AbortSignal,
  ): Promise<ModeratedReview | 'review_not_found' | 'review_already_hidden' | 'review_not_hidden'>;
}
