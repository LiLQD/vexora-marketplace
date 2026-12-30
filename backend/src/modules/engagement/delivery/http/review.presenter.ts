import type { ModeratedReview, StatusChange } from '../../domain/moderation.js';
import type { OwnReview, Reply, Review } from '../../domain/review.js';

export const presentReply = ({ text, createdAt, updatedAt }: Reply) => ({
  text,
  created_at: createdAt,
  updated_at: updatedAt,
});

export const present = ({ id, rating, text, createdAt, updatedAt, reply }: Review) => ({
  id,
  rating,
  text,
  created_at: createdAt,
  updated_at: updatedAt,
  reply: reply && presentReply(reply),
});

export const presentOwn = (review: OwnReview) => ({
  ...present(review),
  hidden_reason: review.hiddenReason,
});

export const presentModerated = (review: ModeratedReview) => ({
  ...present(review),
  buyer_id: review.buyerId,
  product_id: review.productId,
  status: review.hiddenAt ? 'hidden' : 'visible',
  hidden_at: review.hiddenAt,
  hidden_reason: review.hiddenReason,
});

export const presentChange = ({ actorId, changedAt, ...change }: StatusChange) => ({
  status: change.status,
  reason: change.reason,
  actor_id: actorId,
  rating: change.rating,
  text: change.text,
  reply: change.reply,
  changed_at: changedAt,
});
