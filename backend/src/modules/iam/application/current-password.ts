import { AppError } from '../../../shared/errors/app-error.js';
import type { PasswordHasher } from '../domain/password.js';
import type { UserRepository } from '../domain/user.js';

/**
 * Returns the stored hash that the password matched. The caller must check, with
 * the account locked, that this hash is still the stored one.
 */
export async function checkCurrentPassword(
  users: UserRepository,
  passwords: PasswordHasher,
  userId: string,
  password: string,
  signal: AbortSignal,
): Promise<string> {
  const found = await users.findById(userId, signal);
  if (!found?.passwordHash) throw sessionEnded();
  if (!(await passwords.verify(password, found.passwordHash))) {
    throw new AppError('validation', 'incorrect_password', 'Current password is incorrect', {
      fields: { current_password: 'is incorrect' },
    });
  }
  return found.passwordHash;
}

/** Another change, a reset, or a logout ended the session while this request was running. */
export function sessionEnded(): AppError {
  return new AppError('unauthenticated', 'unauthenticated', 'Log in to continue');
}
