import { AppError } from '../../../shared/errors/app-error.js';
import {
  normalizeEmail,
  type PasswordHasher,
  type User,
  type UserRepository,
  validateRegistration,
} from '../domain/user.js';

export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
  ) {}

  async execute(rawEmail: string, password: string): Promise<User> {
    const email = normalizeEmail(rawEmail);
    const fields = validateRegistration(email, password);
    if (Object.keys(fields).length > 0) {
      throw new AppError('validation', 'validation_failed', 'Invalid registration fields', {
        fields,
      });
    }
    return this.users.create(email, await this.passwords.hash(password));
  }
}
