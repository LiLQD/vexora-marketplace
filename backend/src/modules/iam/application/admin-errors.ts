import { AppError } from '../../../shared/errors/app-error.js';

export function adminRequired(): AppError {
  return new AppError('forbidden', 'admin_required', 'Only an admin can do this');
}

export function userNotFound(): AppError {
  return new AppError('not_found', 'user_not_found', 'User not found');
}

export function userNotVerified(): AppError {
  const message = 'This user has not verified their email yet';
  return new AppError('conflict', 'user_not_verified', message);
}

export function userNotActive(): AppError {
  const message = 'This account is suspended or deactivated';
  return new AppError('conflict', 'user_not_active', message);
}

export function lastAdmin(): AppError {
  return new AppError('conflict', 'last_admin', 'The last admin cannot be removed');
}
