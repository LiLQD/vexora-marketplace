import type { Position } from '../../../shared/paging/page.js';
import { plainTextProblem } from '../../../shared/text/plain-text.js';

export const MAX_RATING = 5;
export const MAX_TEXT = 1_000;

/** The text is empty when the buyer only gave a rating. */
export type ReviewContent = { rating: number; text: string };
export type Review = ReviewContent & { id: string; createdAt: Date; updatedAt: Date };
export type AuthoredReview = Review & { buyerId: string };
/** What strangers see. The name is null when the buyer has none or is not active. */
export type PublicReview = Review & { authorName: string | null };
/** The average has one decimal, and is null without reviews. */
export type RatingSummary = { count: number; average: number | null };

/** Expects a tidy text. */
export const reviewProblems = ({ rating, text }: { rating: number | undefined; text: string }) => ({
  rating: ratingProblem(rating),
  text: plainTextProblem(text, MAX_TEXT, { lineBreaks: true }),
});

function ratingProblem(rating: number | undefined): string | undefined {
  if (rating === undefined) return 'is required';
  if (Number.isSafeInteger(rating) && rating >= 1 && rating <= MAX_RATING) return undefined;
  return `must be a whole number from 1 to ${MAX_RATING}`;
}

/** Each buyer has at most one review of a product. An aborted signal must leave no later effect. */
export interface ReviewRepository {
  /** Creates the review, or replaces its content. It keeps its place in the list. */
  save(
    buyerId: string,
    productId: string,
    content: ReviewContent,
    signal: AbortSignal,
  ): Promise<Review>;
  find(buyerId: string, productId: string, signal: AbortSignal): Promise<Review | undefined>;
  /** Does nothing if there is no review. */
  remove(buyerId: string, productId: string, signal: AbortSignal): Promise<void>;
  summarize(productId: string, signal: AbortSignal): Promise<RatingSummary>;
  /** The newest first, starting behind a position. */
  list(
    productId: string,
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ): Promise<AuthoredReview[]>;
}

/** Implemented by order. */
export interface Purchases {
  /** Whether a completed order of this buyer contains the product. That never changes back. */
  include(buyerId: string, productId: string, signal: AbortSignal): Promise<boolean>;
}

/** Implemented by catalog. */
export interface PublicProducts {
  /** Returns the products that the public can see, by ID. */
  findMany(
    productIds: readonly string[],
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, unknown>>;
}

/** Implemented by iam. */
export interface Authors {
  /** Returns the names by user ID. Leaves out users who are not active or have no name. */
  findMany(userIds: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, string>>;
}
