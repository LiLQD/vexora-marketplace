import { plainTextProblem } from '../../../shared/text/plain-text.js';
import type { Reply } from './review.js';

export const MAX_REPLY = 1_000;

/** Expects a tidy text. */
export const replyProblem = (text: string): string | undefined =>
  text === '' ? 'is required' : plainTextProblem(text, MAX_REPLY, { lineBreaks: true });

/** Works on visible reviews only. An aborted signal must leave no later effect. */
export interface ReplyRepository {
  findProductId(reviewId: string, signal: AbortSignal): Promise<string | undefined>;
  /** Creates the reply, or replaces its text. Returns undefined if the review is gone or hidden. */
  saveReply(reviewId: string, text: string, signal: AbortSignal): Promise<Reply | undefined>;
  /** Does nothing if there is no reply. */
  removeReply(reviewId: string, signal: AbortSignal): Promise<void>;
}

/** Implemented by vendor. */
export interface Sellers {
  /** Returns the shop a user sells for, and whether it is approved now. */
  find(
    userId: string,
    signal: AbortSignal,
  ): Promise<{ shopId: string; approved: boolean } | undefined>;
}

/** Implemented by catalog. */
export interface ProductShops {
  /** Returns the shop of a product, whether it is published or not. */
  find(productId: string, signal: AbortSignal): Promise<string | undefined>;
}
