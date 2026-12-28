import type { TokenDigest } from './token.js';

/** Issues single-use tokens that are sent by email. An aborted signal must leave no later effect. */
export interface EmailTokenRepository {
  /** Returns false when the account is not eligible or is in the resend cooldown. */
  reserve(email: string, digest: TokenDigest, signal: AbortSignal): Promise<boolean>;
  /** Affects only the matching token, and only while it is still being sent. */
  finishDelivery(digest: TokenDigest, sent: boolean, signal: AbortSignal): Promise<void>;
  /** A cheap check before hashing. Only confirming decides, because this can become outdated. */
  isUsable(digest: TokenDigest, signal: AbortSignal): Promise<boolean>;
}

export interface EmailTokenSender {
  send(email: string, token: string, signal: AbortSignal): Promise<void>;
}
