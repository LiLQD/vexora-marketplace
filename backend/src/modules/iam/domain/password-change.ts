import type { TokenDigest } from './token.js';

export type PasswordChange = {
  userId: string;
  /** The stored hash that the current password was checked against. */
  checkedHash: string;
  newHash: string;
  /** The session that asks for the change, and the one that takes its place. */
  currentSession: TokenDigest;
  newSession: TokenDigest;
  /** What the client of the new session calls itself, or null. */
  userAgent: string | null;
};

export interface PasswordChangeRepository {
  /**
   * Stores the new hash, ends every session, opens the new one, and cancels a pending
   * reset or email change together. Returns false, changing nothing, when the current session has ended
   * or the password is no longer the one that was checked. An aborted signal must leave
   * no later effect.
   */
  change(change: PasswordChange, signal: AbortSignal): Promise<boolean>;
}

export interface PasswordChangeNotifier {
  passwordChanged(email: string, signal: AbortSignal): Promise<void>;
}
