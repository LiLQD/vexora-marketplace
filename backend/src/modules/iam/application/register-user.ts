import { AppError } from '../../../shared/errors/app-error.js';
import { isValidEmail, normalizeEmail, type User, type UserRepository } from '../domain/user.js';

export class RegisterUser {
  constructor(private readonly users: UserRepository) {}

  /** Creates an account without a password; its owner chooses one when verifying the email. */
  async execute(rawEmail: string): Promise<User> {
    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) {
      throw new AppError('validation', 'validation_failed', 'Invalid registration fields', {
        fields: { email: 'must be a conventional ASCII email address of at most 254 bytes' },
      });
    }
    return this.users.create(email);
  }
}
