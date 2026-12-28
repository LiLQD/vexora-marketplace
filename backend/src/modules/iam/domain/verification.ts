import type { EmailTokenRepository } from './email-token.js';
import type { TokenDigest } from './token.js';

export interface VerificationRepository extends EmailTokenRepository {
  /**
   * Uses the token, stores the password hash, and activates the account together.
   * Returns false when the token is unknown, expired, used, failed, or replaced.
   */
  confirm(digest: TokenDigest, passwordHash: string, signal: AbortSignal): Promise<boolean>;
}
