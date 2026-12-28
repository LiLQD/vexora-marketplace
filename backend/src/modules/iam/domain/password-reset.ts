import type { EmailTokenRepository } from './email-token.js';
import type { TokenDigest } from './token.js';

export interface PasswordResetRepository extends EmailTokenRepository {
  /**
   * Uses the token, stores the password hash, and ends every session of the user together.
   * Returns the user's email, or undefined when the token is unknown, expired, used,
   * failed, or replaced.
   */
  confirm(
    digest: TokenDigest,
    passwordHash: string,
    signal: AbortSignal,
  ): Promise<string | undefined>;
}
