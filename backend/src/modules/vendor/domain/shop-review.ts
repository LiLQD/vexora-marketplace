import type { Shop, ShopStatus } from './shop.js';

export const DECISIONS = ['approved', 'rejected'] as const;
export type Decision = (typeof DECISIONS)[number];

/** A shop as admins see it. */
export type ReviewedShop = Shop & {
  ownerId: string;
  /** Goes up with every edit by the owner. */
  version: number;
  /** When the shop last started waiting for review. */
  submittedAt: Date;
};

export type ShopReview = {
  shopId: string;
  reviewerId: string;
  /** The version the reviewer read, as text. */
  version: string;
  decision: Decision;
  /** Only rejections have one. */
  reason: string | null;
  requestId: string;
};

/** The last shop of a page. */
export type QueuePosition = Pick<ReviewedShop, 'id' | 'submittedAt'>;

export interface ShopReviewRepository {
  /** The longest waiting first, starting behind a position. */
  list(
    status: ShopStatus,
    after: QueuePosition | undefined,
    limit: number,
    signal: AbortSignal,
  ): Promise<ReviewedShop[]>;
  findOwner(shopId: string, signal: AbortSignal): Promise<string | undefined>;
  /**
   * Decides about a pending shop, if it is still the version that was read, and
   * keeps the decision in the history in the same transaction. An aborted signal
   * must leave no later effect.
   */
  review(
    review: ShopReview,
    signal: AbortSignal,
  ): Promise<ReviewedShop | 'shop_not_found' | 'shop_not_pending' | 'shop_changed'>;
}

/** Implemented by IAM, which owns the accounts. */
export interface ShopOwners {
  find(
    ownerId: string,
    signal: AbortSignal,
  ): Promise<{ email: string; active: boolean } | undefined>;
}

export interface ShopReviewNotifier {
  shopApproved(email: string, shopName: string, signal: AbortSignal): Promise<void>;
  shopRejected(email: string, shopName: string, reason: string, signal: AbortSignal): Promise<void>;
}
