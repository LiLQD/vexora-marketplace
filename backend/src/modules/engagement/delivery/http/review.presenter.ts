import type { Review } from '../../domain/review.js';

export const present = ({ id, rating, text, createdAt, updatedAt }: Review) => ({
  id,
  rating,
  text,
  created_at: createdAt,
  updated_at: updatedAt,
});
