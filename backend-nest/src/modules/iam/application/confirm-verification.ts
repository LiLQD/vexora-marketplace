import { AppError } from '../../../shared/errors/app-error.js';
import { verificationDigest, type VerificationRepository } from '../domain/verification.js';

export class ConfirmVerification {
  constructor(private readonly verifications: VerificationRepository) {}

  async execute(token: string, signal: AbortSignal): Promise<void> {
    const digest = verificationDigest(token);
    if (!digest || !(await this.verifications.confirm(digest, signal))) {
      const message = 'Verification token is invalid or expired';
      throw new AppError('validation', 'invalid_verification_token', message);
    }
  }
}
