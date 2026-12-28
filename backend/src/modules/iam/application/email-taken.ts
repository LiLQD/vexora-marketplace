import { AppError } from '../../../shared/errors/app-error.js';

export function emailTaken(): AppError {
  return new AppError('conflict', 'email_exists', 'An account with this email already exists');
}
