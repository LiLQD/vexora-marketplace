import type { TokenDigest } from './token.js';

/** Issuing and activating are atomic. An aborted signal must leave no later effect. */
export interface VerificationRepository {
  /** Returns false when the account is not eligible or is in the resend cooldown. */
  reserve(email: string, digest: TokenDigest, signal: AbortSignal): Promise<boolean>;
  /** Affects only the matching token, and only while it is still being sent. */
  finishDelivery(digest: TokenDigest, sent: boolean, signal: AbortSignal): Promise<void>;
  /** A cheap check before hashing. Only confirm() decides, because this can become outdated. */
  isUsable(digest: TokenDigest, signal: AbortSignal): Promise<boolean>;
  /**
   * Uses the token, stores the password hash, and activates the account together.
   * Returns false when the token is unknown, expired, used, failed, or replaced.
   */
  confirm(digest: TokenDigest, passwordHash: string, signal: AbortSignal): Promise<boolean>;
}

export interface VerificationSender {
  send(email: string, token: string, signal: AbortSignal): Promise<void>;
}
