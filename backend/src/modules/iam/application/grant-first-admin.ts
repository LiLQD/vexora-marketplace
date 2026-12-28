import { AppError } from '../../../shared/errors/app-error.js';
import type { RoleRepository } from '../domain/role.js';
import { isValidEmail, normalizeEmail } from '../domain/user.js';
import { userNotActive, userNotFound, userNotVerified } from './admin-errors.js';

/** For an operator with database access. Afterwards, admins manage each other. */
export class GrantFirstAdmin {
  constructor(private readonly roles: RoleRepository) {}

  async execute(rawEmail: string, signal: AbortSignal): Promise<void> {
    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) {
      throw new AppError('validation', 'validation_failed', 'EMAIL must be a valid email address');
    }
    const outcome = await this.roles.grantFirstAdmin(email, signal);
    if (outcome === 'user_not_found') throw userNotFound();
    if (outcome === 'user_not_verified') throw userNotVerified();
    if (outcome === 'user_not_active') throw userNotActive();
    if (outcome === 'admin_exists') {
      throw new AppError('conflict', 'admin_exists', 'There is already an admin');
    }
  }
}
