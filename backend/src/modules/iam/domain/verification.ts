import { createHash, randomBytes } from 'node:crypto';

/** SHA-256 of an encoded token. Only the digest is ever stored. */
export type TokenDigest = Buffer;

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

const digestOf = (token: string): TokenDigest => createHash('sha256').update(token).digest();

export function newVerificationToken(): { token: string; digest: TokenDigest } {
  const token = randomBytes(32).toString('base64url');
  return { token, digest: digestOf(token) };
}

/** Returns undefined unless the token is the canonical encoding of 32 bytes. */
export function verificationDigest(token: string): TokenDigest | undefined {
  const bytes = Buffer.from(token, 'base64url');
  // Decoding ignores invalid characters and spare bits, so compare the round trip.
  if (bytes.length !== 32 || bytes.toString('base64url') !== token) return undefined;
  return digestOf(token);
}
