import type { TokenDigest } from './token.js';
import type { User } from './user.js';

/** An aborted signal must leave no later effect. */
export interface SessionRepository {
  /**
   * Also deletes the user's expired sessions and the replaced session, whoever owns it.
   * Returns false, changing nothing, when the account is not active.
   */
  create(
    userId: string,
    digest: TokenDigest,
    signal: AbortSignal,
    replaced?: TokenDigest,
  ): Promise<boolean>;
  /** Returns the owner of a live session and records that it was used. */
  findUser(digest: TokenDigest, signal: AbortSignal): Promise<User | undefined>;
  remove(digest: TokenDigest, signal: AbortSignal): Promise<void>;
}
