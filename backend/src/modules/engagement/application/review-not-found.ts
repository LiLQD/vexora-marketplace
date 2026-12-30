import { AppError } from '../../../shared/errors/app-error.js';

export const reviewNotFound = () =>
  new AppError('not_found', 'review_not_found', 'Review not found');
