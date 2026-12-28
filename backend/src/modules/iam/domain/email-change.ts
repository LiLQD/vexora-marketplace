import type { EmailTokenDelivery } from './email-token.js';
import type { TokenDigest } from './token.js';
import type { User } from './user.js';

export type EmailChangeRequest = {
  userId: string;
  /** The stored hash that the current password was checked against. */
  checkedHash: string;
  /** The session that asks for the change. */
  currentSession: TokenDigest;
  /** Canonical. */
  newEmail: string;
  digest: TokenDigest;
};

export type EmailChangeConfirmation = {
  userId: string;
  digest: TokenDigest;
  /** The session that confirms, and the one that takes its place. */
  currentSession: TokenDigest;
  newSession: TokenDigest;
  /** What the client of the new session calls itself, or null. */
  userAgent: string | null;
};

/** An aborted signal must leave no later effect. */
export interface EmailChangeRepository extends EmailTokenDelivery {
  /**
   * Replaces the user's pending change. `session_ended` also covers a password
   * that is no longer the one that was checked.
   */
  reserve(
    request: EmailChangeRequest,
    signal: AbortSignal,
  ): Promise<'reserved' | 'cooldown' | 'email_taken' | 'session_ended'>;
  /**
   * Uses the token, moves the account to the new email, ends every session, opens the
   * new one, and cancels a pending password reset together. Changes nothing otherwise.
   */
  confirm(
    confirmation: EmailChangeConfirmation,
    signal: AbortSignal,
  ): Promise<
    { user: User; previousEmail: string } | 'invalid_token' | 'email_taken' | 'session_ended'
  >;
}

export interface EmailChangeMessages {
  /** Goes to the new address, to prove that the user can read it. */
  sendEmailChange(newEmail: string, token: string, signal: AbortSignal): Promise<void>;
  /** These go to the current and the previous address, whose owner may not have asked. */
  emailChangeRequested(currentEmail: string, signal: AbortSignal): Promise<void>;
  emailChanged(previousEmail: string, signal: AbortSignal): Promise<void>;
}
