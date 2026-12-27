import { AppError } from '../../../shared/errors/app-error.js';
import { type PasswordHasher, passwordProblem } from '../domain/password.js';
import { tokenDigest } from '../domain/token.js';
import type { VerificationRepository } from '../domain/verification.js';

export class ConfirmVerification {
  constructor(
    private readonly verifications: VerificationRepository,
    private readonly passwords: PasswordHasher,
  ) {}

  /** The token proves mailbox ownership, so its holder chooses the account's password. */
  async execute(token: string, password: string, signal: AbortSignal): Promise<void> {
    const problem = passwordProblem(password);
    if (problem) {
      throw new AppError('validation', 'validation_failed', 'Invalid verification fields', {
        fields: { password: problem },
      });
    }
    const digest = tokenDigest(token);
    // Checked before hashing, so made-up tokens cannot trigger expensive work.
    if (!digest || !(await this.verifications.isUsable(digest, signal))) throw invalidToken();
    // Hashed before the transaction, so no lock is held meanwhile.
    const passwordHash = await this.passwords.hash(password);
    if (!(await this.verifications.confirm(digest, passwordHash, signal))) throw invalidToken();
  }
}

function invalidToken(): AppError {
  const message = 'Verification token is invalid or expired';
  return new AppError('validation', 'invalid_verification_token', message);
}
