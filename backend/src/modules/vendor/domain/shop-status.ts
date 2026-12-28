import type { ReviewedShop } from './shop-review.js';

/** What an admin can set once a shop was approved. */
export const SETTABLE_STATUSES = ['approved', 'suspended'] as const;
export type SettableStatus = (typeof SETTABLE_STATUSES)[number];

export type ShopStatusChange = {
  shopId: string;
  actorId: string;
  status: SettableStatus;
  reason: string;
  /** The version the admin read, as text. Null for a suspension, which an edit must not stop. */
  version: string | null;
  requestId: string;
};

export interface ShopStatusRepository {
  findOwner(shopId: string, signal: AbortSignal): Promise<string | undefined>;
  /**
   * Suspends an approved shop, or restores a suspended one, and keeps that in the
   * history in the same transaction. An aborted signal must leave no later effect.
   */
  changeStatus(
    change: ShopStatusChange,
    signal: AbortSignal,
  ): Promise<
    ReviewedShop | 'shop_not_found' | 'shop_not_approved' | 'shop_not_suspended' | 'shop_changed'
  >;
}

export interface ShopStatusNotifier {
  shopSuspended(
    email: string,
    shopName: string,
    reason: string,
    signal: AbortSignal,
  ): Promise<void>;
  shopRestored(email: string, shopName: string, signal: AbortSignal): Promise<void>;
}
