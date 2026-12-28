import type { TokenDigest } from './token.js';

/** An aborted signal must leave no later effect. */
export interface EmailTokenDelivery {
  /** Affects only the matching token, and only while it is still being sent. */
  finishDelivery(digest: TokenDigest, sent: boolean, signal: AbortSignal): Promise<void>;
}

/** Issues single-use tokens to the email address of an account. */
export interface EmailTokenRepository extends EmailTokenDelivery {
  /** Returns false when the account is not eligible or is in the resend cooldown. */
  reserve(email: string, digest: TokenDigest, signal: AbortSignal): Promise<boolean>;
  /** A cheap check before hashing. Only confirming decides, because this can become outdated. */
  isUsable(digest: TokenDigest, signal: AbortSignal): Promise<boolean>;
}

export interface EmailTokenSender {
  send(email: string, token: string, signal: AbortSignal): Promise<void>;
}
