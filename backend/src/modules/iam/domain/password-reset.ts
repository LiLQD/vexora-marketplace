import type { EmailTokenRepository } from './email-token.js';
import type { TokenDigest } from './token.js';

export interface PasswordResetRepository extends EmailTokenRepository {
  /**
   * Uses the token, stores the password hash, ends every session of the user, and cancels a
   * pending email change together.
   * Returns the user's email, or undefined when the token is unknown, expired, used,
   * failed, or replaced.
   */
  confirm(
    digest: TokenDigest,
    passwordHash: string,
    signal: AbortSignal,
  ): Promise<string | undefined>;
}
