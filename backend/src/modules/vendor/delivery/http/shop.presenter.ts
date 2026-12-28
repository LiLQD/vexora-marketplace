import type { Shop } from '../../domain/shop.js';
import type { ReviewedShop } from '../../domain/shop-review.js';

/** What the owner sees. */
export const presentShop = (shop: Shop) => ({
  id: shop.id,
  name: shop.name,
  slug: shop.slug,
  description: shop.description,
  status: shop.status,
  rejection_reason: shop.rejectionReason,
  suspension_reason: shop.suspensionReason,
  approved_at: shop.approvedAt,
  created_at: shop.createdAt,
  updated_at: shop.updatedAt,
});

/** What an admin sees. The version is text, to be sent back as it is. */
export const presentReviewedShop = (shop: ReviewedShop) => ({
  ...presentShop(shop),
  owner_id: shop.ownerId,
  version: String(shop.version),
  submitted_at: shop.submittedAt,
});
