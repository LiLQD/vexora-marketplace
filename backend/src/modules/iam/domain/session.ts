import type { TokenDigest } from './token.js';
import type { User } from './user.js';

export type NewSession = {
  userId: string;
  digest: TokenDigest;
  /** The stored email and hash that the login was checked against. */
  checkedEmail: string;
  checkedHash: string;
  /** What the client calls itself, or null. */
  userAgent: string | null;
  replaced?: TokenDigest | undefined;
};

/** An aborted signal must leave no later effect. */
export interface SessionRepository {
  /**
   * Also deletes the user's expired sessions and the replaced session, whoever owns it.
   * Returns false, changing nothing, when the account is not active or its email
   * or password is no longer the one that was checked.
   */
  create(session: NewSession, signal: AbortSignal): Promise<boolean>;
  /** Returns the owner of a live session and records that it was used. */
  findUser(digest: TokenDigest, signal: AbortSignal): Promise<User | undefined>;
  remove(digest: TokenDigest, signal: AbortSignal): Promise<void>;
}
